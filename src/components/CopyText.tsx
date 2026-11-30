"use client";

import { useState } from "react";

export function CopyText({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <span className="copy">
      <code>{value}</code>
      <button
        type="button"
        className="link"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          });
        }}
      >
        {done ? "Copiat ✓" : "Copiază"}
      </button>
    </span>
  );
}
