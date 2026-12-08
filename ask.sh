#!/bin/sh
# Ask Holy AI one question: sh ask.sh "How do I stop worrying?"
cd "$(dirname "$0")" && node --env-file=.env -e '
fetch("http://127.0.0.1:8787/v1/chat", { method: "POST", headers: { authorization: "Bearer " + process.env.HOLY_API_KEY },
  body: JSON.stringify({ messages: [{ role: "user", content: process.argv[1] }] }) })
  .then((r) => r.json())
  .then((r) => console.log("\n" + (r.answer ?? r.error.message) + "\n\n" + (r.verses ?? []).map((v) => v.ref + "  " + v.text).join("\n")))
  .catch(() => console.log("Holy AI is not running. Start it: node --env-file=.env src/main.ts"))
' "$1"
