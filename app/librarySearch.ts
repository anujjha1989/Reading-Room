import { normalized, type Book } from "./catalogModel";

function oneEdit(left: string, right: string) {
  if (Math.abs(left.length - right.length) > 1) return false;
  let index = 0;
  while (index < left.length && left[index] === right[index]) index++;
  if (left.length !== right.length) {
    const [short, long] = left.length < right.length ? [left, right] : [right, left];
    return short.slice(index) === long.slice(index + 1);
  }
  return left.slice(index + 1) === right.slice(index + 1) ||
    (left[index] === right[index + 1] && left[index + 1] === right[index] &&
      left.slice(index + 2) === right.slice(index + 2));
}

// Run the typo pass only after an ordinary catalogue search comes up empty.
export function findLibraryMatches(books: Book[], term: string) {
  const exact = books.filter(book => !term || book.searchText.includes(term));
  if (exact.length || term.length < 4) return { matches: exact, closeMatches: false, suggestion: "" };

  const words = term.split(/\s+/);
  const matches: Book[] = [];
  const corrections = new Set<string>();
  for (const book of books) {
    const names = [book.title, book.author || ""];
    const tokens = normalized(names.join(" ")).split(/\s+/);
    let correction = "";
    const corrected = [];
    for (const word of words) {
      if (tokens.includes(word)) {
        corrected.push(word);
      } else if (!correction && word.length >= 4) {
        correction = tokens.find(token => token.length >= 3 && oneEdit(word, token)) || "";
        if (!correction) break;
        corrected.push(correction);
      } else {
        break;
      }
    }
    if (corrected.length !== words.length || !correction) continue;
    matches.push(book);
    const correctedTerm = corrected.join(" ");
    corrections.add(names.find(name => normalized(name) === correctedTerm) || "");
  }
  return {
    matches,
    closeMatches: matches.length > 0,
    suggestion: corrections.size === 1 ? [...corrections][0] : "",
  };
}
