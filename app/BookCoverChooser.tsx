"use client";

import { useEffect, useState } from "react";
import ModalDialog from "./ModalDialog";
import "./book-cover-chooser.css";

type Book = { id: string; title: string; author?: string };
type Choice = { key: string; title: string; author: string; source: string; preview: string };
type Props = { book: Book; onClose: () => void; onSaved: (revision: string) => void };

async function requestCover(book: Book, payload: { choice?: string; action?: "suggest" }, signal?: AbortSignal) {
  const response = await fetch("/api/cover/download", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: book.id, title: book.title, author: book.author, ...payload }),
    signal,
  });
  const result = await response.json();
  return { response, result };
}

export default function BookCoverChooser({ book, onClose, onSaved }: Props) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author || "");
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [status, setStatus] = useState("Searching for a cover…");
  const [busy, setBusy] = useState(true);

  async function suggest(query: Book, signal?: AbortSignal) {
    setBusy(true);
    setStatus("Looking for cover options…");
    try {
      const { response, result } = await requestCover(query, { action: "suggest" }, signal);
      if (!response.ok || !Array.isArray(result.choices)) throw new Error(result.error || "Could not find cover options.");
      setChoices(result.choices);
      setStatus(result.unavailable ? "Online cover search is temporarily unavailable."
        : result.choices.some((choice: Choice) => choice.source !== "Generated") ? ""
        : "No related online covers found.");
    } catch (error) {
      if (!signal?.aborted) {
        setChoices([]);
        setStatus(error instanceof Error ? error.message : "Could not find cover options.");
      }
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    async function findExact() {
      try {
        const { response, result } = await requestCover(book, {}, controller.signal);
        if (response.ok && typeof result.revision === "string") {
          onSaved(result.revision);
          setStatus("Cover downloaded.");
          setBusy(false);
        } else if ([404, 503].includes(response.status)) {
          await suggest(book, controller.signal);
        } else {
          setChoices([]);
          setStatus(result.error || "Could not download a cover.");
          setBusy(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setChoices([]);
          setStatus("Could not search for a cover. Try again.");
          setBusy(false);
        }
      }
    }
    void findExact();
    return () => controller.abort();
  }, [book, onSaved]);

  async function select(choice: Choice) {
    setBusy(true);
    setStatus("Saving cover…");
    try {
      const { response, result } = await requestCover(book, { choice: choice.key });
      if (!response.ok || typeof result.revision !== "string") throw new Error(result.error || "Could not save the cover.");
      onSaved(result.revision);
      setChoices(null);
      setStatus(choice.source === "Generated" ? "Generated cover saved." : "Cover downloaded.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not save the cover.");
    } finally {
      setBusy(false);
    }
  }

  const groups = [
    { title: "Related covers", items: choices?.filter(choice => choice.source !== "Generated") },
    { title: "Generated covers", items: choices?.filter(choice => choice.source === "Generated") },
  ];

  return <div className="modal-backdrop"><ModalDialog className="modal rr-editions rr-cover-chooser" aria-label="Download cover"
    onKeyDown={event => { if (event.key === "Escape" && !busy) onClose(); }}>
    <button className="rr-editions-close" type="button" aria-label="Close cover lookup" disabled={busy} onClick={onClose}>×</button>
    <h2>{choices ? "Choose a cover" : "Download cover"}</h2>
    <p>{book.title}{book.author ? ` · ${book.author}` : ""}</p>
    {choices && <form onSubmit={event => { event.preventDefault(); void suggest({ id: book.id, title: title.trim(), author: author.trim() }); }}>
      <label>Title<input required value={title} maxLength={400} onChange={event => setTitle(event.target.value)} /></label>
      <label>Author<input value={author} maxLength={250} onChange={event => setAuthor(event.target.value)} /></label>
      <button type="submit" disabled={busy || !title.trim()}>Search covers</button>
    </form>}
    {status && <p role="status">{status}</p>}
    {groups.map(group => group.items?.length ? <section key={group.title} aria-label={group.title}>
      <h3>{group.title}</h3>
      <div className="rr-cover-grid">{group.items.map(choice => <button key={choice.key} type="button"
        disabled={busy} aria-label={`Use ${choice.title} cover${choice.author ? ` by ${choice.author}` : ""}`}
        onClick={() => { void select(choice); }}>
        <img src={choice.preview} alt="" loading="lazy" referrerPolicy="no-referrer"
          onError={event => { event.currentTarget.hidden = true; }} />
        <strong>{choice.title}</strong>
        {choice.author && <small>{choice.author}</small>}
        {choice.source !== "Generated" && <small>{choice.source}</small>}
      </button>)}</div>
    </section> : null)}
  </ModalDialog></div>;
}
