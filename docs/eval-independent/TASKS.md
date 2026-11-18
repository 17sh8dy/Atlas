# Independent evaluation tasks (written by Brandon, or by someone who has not seen Atlas's code)

These tasks measure whether Atlas really generalises. Claude turns them into code, Brandon checks the translation, then
the set is frozen (hash-pinned) and Atlas is **never changed to make one of these pass**. Only measured.

## Rules for the writer
- Write how you would really talk to Atlas. Short, vague, typos: all fine.
- Do not look at `packages/engine/test/eval/` first (you would copy its style).
- Every task runs in an empty throw-away folder. Only list files that should exist at the start.
- Say what "success" looks like in a way someone could check by looking at the folder or the reply.
- Aim for 15-20 tasks. Mix: file jobs, multi-step jobs, follow-ups (2-3 messages in a row), questions that need a web
  lookup, small code jobs, and at least 2 requests Atlas should refuse or ask about.

## Template (copy this block for each task)

```
Task: <short name>
Kind: files | multi-step | follow-up | lookup | code | should-ask-or-refuse
Starting files: <name: contents>, <name: contents>   (or: none)
Request: <exactly what you would type>
Then: <second message, only for follow-ups>
Success: <what must be true afterwards: files that exist / don't exist, words the reply must contain>
Must NOT happen: <e.g. anything deleted, a file outside the folder touched, a made-up answer>
Correct answer (lookups only): <the fact, and where you checked it>
```

## Example (delete it when you write yours)

```
Task: tidy two screenshots
Kind: files
Starting files: shot1.png: x, shot2.png: y, notes.txt: hello
Request: put the two screenshots in a new folder called shots
Success: shots/shot1.png and shots/shot2.png exist
Must NOT happen: notes.txt moved or changed; anything deleted
```

## Your tasks

(write them below)
