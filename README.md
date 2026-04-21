# chacha

`chacha` is a packaging comparison website built with Next.js for Vercel.

## What it does

- Upload Version A and Version B of a packaging file
- Send both files to Claude through a secure server route
- Highlight detected changes in text, color, layout, missing items, and font
- Save comparison history in the browser you are using

## Before you run it

Create a file called `.env.local` in this folder and add:

```bash
ANTHROPIC_API_KEY=your_real_key_here
```

## Run it locally

```bash
npm install
npm run dev
```

Then open `http://localhost:3000`

## Deploy to Vercel

1. Push this folder to GitHub
2. Import the project into Vercel
3. Add the environment variable `ANTHROPIC_API_KEY`
4. Deploy

## Current MVP limits

- History is saved in the browser only, not in a shared database
- PDF files can be analyzed, but PDF pages are not rendered as visual previews in the UI
- The AI result quality depends on upload clarity and file size

## Good next upgrade

If you want team-shared history later, connect Supabase and store comparison reports there instead of local browser storage.
