#!/usr/bin/env python3
"""Install safe import checks into the restored user scanner, without app edits."""
import argparse,datetime,fcntl,hashlib,json,re,shutil,subprocess
from pathlib import Path
FILES=['epub-word-reflow.py','epub-layout-check.py','drive-scan.mjs']
OLD_SCANNER='abe5dc3815009c1fa13dcb3222dc80afe3683e653ad1371bb94e0be1336bddb4'
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def patch_runner(text):
    if 'READING_ROOM_IMPORT_REFLOW' in text or 'formatting_note=' in text:raise ValueError('Formatting hook already installed')
    command=r'^  node \S+/drive-scan\.mjs "\$CATALOG" "\$FILTERED" "\$NEXT" "\$SUMMARY"$'
    if len(re.findall(command,text,re.M))!=1:raise ValueError('Incremental scan hook not recognised')
    text=re.sub(command,lambda m:'  READING_ROOM_IMPORT_REFLOW=1 READING_ROOM_REFLOW_BACKUPS="$DATA/import-originals" \\\n  '+m.group(0),text,count=1,flags=re.M)
    lines=text.splitlines();indices=[i for i,l in enumerate(lines) if l.startswith('status ready "$([ "$SCAN_MODE" = incremental ]')]
    if len(indices)!=1:raise ValueError('Completion message not recognised')
    i=indices[0];old='Scan complete.")"'
    if lines[i].count(old)!=1:raise ValueError('Completion message differs')
    lines[i]=lines[i].replace(old,'Scan complete.")${formatting_note:+ $formatting_note}"')
    lines.insert(i,'formatting_note=$(node -e \'process.stdout.write(require(process.argv[1]).formatting?.message || "")\' "$SUMMARY")')
    return '\n'.join(lines)+'\n'
def main():
    p=argparse.ArgumentParser();p.add_argument('candidate',type=Path);p.add_argument('--apply',action='store_true');a=p.parse_args()
    root=Path.home()/'app-restore';scanner=root/'scanner';manifest=json.loads((a.candidate/'hashes.json').read_text())
    with (scanner/'drive-sync.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if digest(scanner/'drive-scan.mjs')!=OLD_SCANNER:raise ValueError('Scanner changed since inspection')
        for name in FILES:
            file=a.candidate/name
            if digest(file)!=manifest['files'][name]:raise ValueError('Candidate hash mismatch: '+name)
            if name.endswith('.py'):compile(file.read_text(),str(file),'exec')
            else:subprocess.run(['/usr/local/bin/node','--check',str(file)],check=True)
        subprocess.run(['python3','-c','from lxml import etree'],check=True)
        runner=scanner/'rr-catalog-rebuild.sh';patched=patch_runner(runner.read_text());subprocess.run(['bash','-n'],input=patched,text=True,check=True)
        if not a.apply:print('Validated candidate hashes, shared repair dependency, scanner lock and both hooks; no writes.');return
        stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ');backup=root/'scanner-backups'/('auto-reflow-'+stamp);backup.mkdir(parents=True)
        names=FILES+['rr-catalog-rebuild.sh'];existing=[n for n in names if (scanner/n).exists()]
        for n in existing:shutil.copy2(scanner/n,backup/n)
        try:
            for name in FILES:
                temp=scanner/(name+'.new');shutil.copy2(a.candidate/name,temp);temp.chmod(0o700);temp.replace(scanner/name)
                if digest(scanner/name)!=manifest['files'][name]:raise ValueError('Installed hash mismatch')
            temp=runner.with_name(runner.name+'.new');temp.write_text(patched);shutil.copymode(runner,temp);temp.replace(runner)
            receipt={'backup':str(backup),'sourceCommit':manifest['sourceCommit'],'installed':{n:digest(scanner/n) for n in names},'newFiles':[n for n in names if n not in existing]}
            (backup/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');print(json.dumps(receipt))
        except BaseException:
            for n in existing:shutil.copy2(backup/n,scanner/n)
            for n in names:
                if n not in existing and (scanner/n).exists():(scanner/n).unlink()
            print('Scanner originals restored; new helper files removed.');raise
if __name__=='__main__':main()
