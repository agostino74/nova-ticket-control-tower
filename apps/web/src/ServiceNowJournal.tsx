import { useState } from "react";

const journalHeader = /^(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)[ \t]+[-–—][ \t]+([^\r\n]*?)[ \t]*\((Note di lavoro|Commenti(?: aggiuntivi)?|Work notes|(?:Additional )?Comments)\)[ \t]*$/gim;

interface JournalEntry {
  timestamp?: string;
  author?: string;
  type?: string;
  text: string;
}

export function parseServiceNowJournal(value: string): JournalEntry[] {
  const content = value.replace(/\r\n?/g, "\n").trim();
  if (!content) return [];
  const headers = [...content.matchAll(journalHeader)];
  const entries: JournalEntry[] = [];
  const introduction = content.slice(0, headers[0]?.index ?? content.length).trim();
  if (introduction) entries.push({ text: introduction });
  headers.forEach((header, index) => {
    const [, date, time, author, type] = header;
    entries.push({
      timestamp: `${date} ${time}`,
      author: author.trim(),
      type: /note di lavoro|work notes/i.test(type) ? "Nota di lavoro" : "Commento",
      text: content.slice(header.index + header[0].length, headers[index + 1]?.index ?? content.length).trim(),
    });
  });
  return entries;
}

export function ServiceNowJournal({ value, label = "Commenti e note di lavoro" }: { value: string; label?: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="servicenow-journal" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{label}</summary>
      {expanded && (
        <ol className="servicenow-journal-entries">
          {parseServiceNowJournal(value).map(({ timestamp, author, type, text }, index) => (
            <li key={index}>
              {timestamp && <div className="servicenow-journal-entry-header">
                <strong>{type}</strong><time>{timestamp}</time>{author && <span>{author}</span>}
              </div>}
              {text && <p>{text}</p>}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
