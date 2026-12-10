"""Bounded Library Genesis search and EPUB import worker."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import sys
import tempfile
from urllib.parse import parse_qs, urlencode, urljoin, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener
from urllib.error import HTTPError
from zipfile import BadZipFile, ZipFile
from xml.etree import ElementTree

from bs4 import BeautifulSoup

ORIGIN = "https://libgen.li"
AGENT = "HomeBooks/1.0 (ebook provider)"
MAX_FILE = 24 * 1024 * 1024
MAX_UNPACKED = 128 * 1024 * 1024
PAGE_SIZE = 25
MD5 = re.compile(r"[0-9a-f]{32}")
CDN_HOST = re.compile(r"cdn[1-9][0-9]?\.booksdl\.lc")
DC = "{http://purl.org/dc/elements/1.1/}"


def provider_url(url):
    parsed = urlparse(url)
    return parsed.netloc == "libgen.li" and parsed.scheme == "https"


class ProviderOnly(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        source = urlparse(request.full_url)
        target = urlparse(newurl)
        file_cdn = (
            source.path == target.path == "/get.php"
            and target.scheme == "https"
            and CDN_HOST.fullmatch(target.netloc)
        )
        if not provider_url(newurl) and not file_cdn:
            raise ValueError("LibGen redirected to an unsupported host.")
        return super().redirect_request(request, fp, code, msg, headers, newurl)


OPENER = build_opener(ProviderOnly())


def request(url, headers=None):
    if not provider_url(url):
        raise ValueError("Unsupported LibGen address.")
    return OPENER.open(Request(url, headers={"User-Agent": AGENT, **(headers or {})}), timeout=10)


def html(url):
    with request(url) as reply:
        data = reply.read(1_500_001)
    if len(data) > 1_500_000:
        raise ValueError("LibGen returned an unusually large results page.")
    return BeautifulSoup(data, "html.parser")


def parse_search(document):
    table = document.select_one("#tablelibgen")
    if table is None:
        if re.search(r"\b(no results|nothing found)\b", document.get_text(" ", strip=True), re.I):
            return {"books": [], "hasMore": False}
        raise ValueError("LibGen did not return its search results. Please try again.")
    rows = table.select("tr")
    books = {}
    row_count = 0
    for row in rows:
        fields = row.find_all("td", recursive=False)
        if not fields:
            continue
        row_count += 1
        if len(fields) < 9:
            continue
        extension = next((index for index, field in enumerate(fields)
                          if field.get_text(strip=True).casefold() == "epub"), -1)
        if extension < 7 or extension + 1 >= len(fields):
            continue
        language = fields[extension - 3].get_text(" ", strip=True)
        if language.casefold() != "english":
            continue
        for link in fields[extension + 1].find_all("a", href=True):
            url = urljoin(ORIGIN, link["href"])
            parsed = urlparse(url)
            digest = parse_qs(parsed.query).get("md5", [""])[0].lower()
            if not (provider_url(url) and parsed.path == "/ads.php" and MD5.fullmatch(digest)):
                continue
            title_field = fields[extension - 7]
            title_link = title_field.find("a", href=re.compile(r"edition\.php"))
            title = (title_link or title_field).get_text(" ", strip=True)[:240]
            if title:
                books[digest] = {
                    "id": digest, "title": title,
                    "author": fields[extension - 6].get_text(" ", strip=True)[:160],
                    "publisher": fields[extension - 5].get_text(" ", strip=True)[:100],
                    "year": fields[extension - 4].get_text(" ", strip=True)[:12],
                    "language": "English",
                    "size": fields[extension - 1].get_text(" ", strip=True)[:30],
                }
            break
    return {"books": list(books.values()), "hasMore": row_count >= PAGE_SIZE}


def search(query, page):
    params = {
        "req": query, "columns[]": ["t", "a"], "objects[]": "f",
        "topics[]": ["f", "l"], "page": page, "filesuns": "all",
    }
    return parse_search(html(f"{ORIGIN}/index.php?{urlencode(params, doseq=True)}"))


def file_url(digest):
    document = html(f"{ORIGIN}/ads.php?md5={digest}")
    for link in document.find_all("a", href=True):
        if link.get_text(strip=True).upper() != "GET":
            continue
        url = urljoin(ORIGIN, link["href"])
        parsed = urlparse(url)
        if not provider_url(url) or parsed.path != "/get.php":
            continue
        params = parse_qs(parsed.query)
        if params.get("md5", [""])[0].lower() == digest and params.get("key"):
            return url
    raise ValueError("The selected EPUB has no direct LibGen download.")


def copy_file(url, stream):
    """Stream the body. The provider also supports ordinary resumable HTTP ranges."""
    try:
        reply = request(url)
    except HTTPError as error:
        if error.code != 503:
            raise
        error.close()
        reply = request(url, {"Range": "bytes=0-131071"})
    with reply:
        if reply.status == 200:
            count = 0
            for piece in iter(lambda: reply.read(65536), b""):
                count += len(piece)
                if count > MAX_FILE:
                    raise ValueError("The EPUB exceeds the download size limit.")
                stream.write(piece)
            return
        count, total = write_range(reply, stream, 0)
    while count < total:
        end = min(count + 131071, total - 1)
        with request(url, {"Range": f"bytes={count}-{end}"}) as reply:
            count, _ = write_range(reply, stream, count, total)


def write_range(reply, stream, start, expected_total=None):
    header = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", reply.headers.get("Content-Range", ""))
    if reply.status != 206 or header is None:
        raise ValueError("The LibGen file server did not return the requested range.")
    offset, end, total = map(int, header.groups())
    if offset != start or not offset <= end < total <= MAX_FILE or (
        expected_total is not None and expected_total != total
    ):
        raise ValueError("The LibGen file changed during download or exceeds the size limit.")
    payload = reply.read(end - offset + 2)
    if len(payload) != end - offset + 1:
        raise ValueError("The LibGen download was incomplete.")
    stream.write(payload)
    return end + 1, total


def read_metadata(archive, name, limit):
    if archive.getinfo(name).file_size > limit:
        raise ValueError("The EPUB contains an oversized metadata entry.")
    return archive.read(name)


def validate_epub(path):
    with ZipFile(path) as archive:
        entries = archive.infolist()
        if len(entries) > 12000 or sum(e.file_size for e in entries) > MAX_UNPACKED:
            raise ValueError("The EPUB is too large to unpack.")
        for entry in entries:
            member = PurePosixPath(entry.filename)
            if member.is_absolute() or ".." in member.parts or "\\" in entry.filename:
                raise ValueError("The EPUB contains an invalid file path.")
        if read_metadata(archive, "mimetype", 40) != b"application/epub+zip":
            raise ValueError("The file is not an EPUB.")
        container = ElementTree.fromstring(read_metadata(archive, "META-INF/container.xml", 65536))
        root = container.find(".//{*}rootfile")
        if root is None or not root.get("full-path"):
            raise ValueError("The EPUB has no package document.")
        package = ElementTree.fromstring(read_metadata(archive, root.get("full-path"), 1024 * 1024))
        title = package.findtext(f".//{DC}title", "").strip()
        author = package.findtext(f".//{DC}creator", "").strip()
        if not title:
            raise ValueError("The EPUB does not contain a book title.")
        if archive.testzip() is not None:
            raise ValueError("The EPUB is corrupt.")
    return title, author


def ebook_name(path, expected_digest):
    checksum = hashlib.md5()
    with path.open("rb") as file:
        for piece in iter(lambda: file.read(65536), b""):
            checksum.update(piece)
    if checksum.hexdigest() != expected_digest:
        raise ValueError("The file did not match the selected LibGen EPUB.")
    title, author = validate_epub(path)
    name = re.sub(r'[^\w .()\-]+', " ", " - ".join(filter(None, [title, author])))
    name = re.sub(r"\s+", " ", name).strip(" .")[:100].rstrip(" .")
    return f"{name or 'Book'} [libgen-{expected_digest}].epub"


def download(digest, folder):
    if not MD5.fullmatch(digest):
        raise ValueError("Select a valid EPUB result.")
    saved = next(folder.glob(f"* [[]libgen-{digest}].epub"), None)
    if saved and saved.is_file() and not saved.is_symlink():
        return {"file": saved.name, "existing": True}
    if not folder.is_dir():
        raise ValueError("The configured New Imports folder is unavailable.")
    with tempfile.NamedTemporaryFile(dir=folder, prefix=".libgen-", suffix=".partial") as stream:
        copy_file(file_url(digest), stream)
        stream.flush()
        os.fsync(stream.fileno())
        temp = Path(stream.name)
        name = ebook_name(temp, digest)
        try:
            os.link(temp, folder / name)
        except FileExistsError:
            raise ValueError("A file with this import name already exists.")
    return {"file": name, "existing": False}


if __name__ == "__main__":
    try:
        operation = sys.argv[1]
        if operation == "validate":
            title, _ = validate_epub(Path(sys.argv[2]))
            result = {"title": title}
        elif operation == "search":
            result = search(sys.argv[2], int(sys.argv[3]))
        else:
            result = download(sys.argv[2], Path(sys.argv[3]))
        print(json.dumps(result, ensure_ascii=False))
    except (BadZipFile, ValueError, KeyError, OSError, ElementTree.ParseError) as error:
        message = str(error) if isinstance(error, ValueError) else "LibGen could not finish this request. Please try again."
        print(json.dumps({"error": message}))
