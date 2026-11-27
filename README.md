# Sextant

Sextant is a job search for Indeed and LinkedIn that runs in the browser. Each person uses their own API keys, and their keys, searches and results are stored on their own device. The site is static files with no server behind it, so whoever hosts it never receives anyone's data.

A person sets up a search plan (job titles, locations, a few filters) and runs it. Several roles can go in one search, separated by commas, such as "Account Executive, Business Development Representative"; each role is searched on its own with the same location, and a job found by more than one role is shown once. Sextant asks the services the person has chosen for matching jobs. Indeed can be searched with [Apify](https://console.apify.com/sign-up) or [HasData](https://app.hasdata.com/sign-up)'s Indeed MCP server, and LinkedIn with Apify or [Apollo.io](https://app.apollo.io/#/signup). Apollo has no job search of its own, so Sextant finds companies hiring for the job title and reads their openings, which costs one Apollo credit per company checked. Setup only asks for the keys the chosen services need, and links to where each one is created. Before saving, it checks each key with a request that costs nothing (Apify's account details, the HasData MCP handshake, Apollo's `auth/health`), and a rejected key stops setup with a plain message. The Keys dialog has the same check.

The Apify actors are run by third parties and can change their output without warning. After each search Sextant counts how many results each source sent and how many it could read. If none could be read, or fewer than half, it says the source has probably changed and links to the GitHub issues page. If a source sent nothing at all, it says so more gently, since that often just means there were no matching jobs.

The plan can be refined by experience level and industry. LinkedIn applies both itself through its own search filters, Apollo.io filters companies by industry, and Indeed, which has no industry filter, gets the industry's words added to its search, for example `Account Executive (software OR SaaS)`. A "Leave out senior titles" option drops titles like Senior, Lead and Director from every source.

Sextant shows each job once. Listings count as the same job when they share a job link or ID (an Apollo.io result often carries the same LinkedIn link as an Apify one), or when the title, company and city match after tidying ("Sr." and "Senior", "Acme Ltd" and "Acme"), which also folds reposts. The main link is the employer's own page where there is one, then LinkedIn, then Indeed, with the rest listed as "also on". Jobs posted by agencies under their own name, or advertised under genuinely different titles, aren't merged, because that would risk hiding real, separate jobs. Jobs found since the person last looked at their results are marked New. Older jobs say when they were first found, and jobs that have been taken down can be shown as no longer listed. Results from a search that finished in a background tab stay marked New until they've actually been on screen, and "Mark all as seen" clears the labels. Each result links to the original posting. The results on screen, with whatever filters are applied, can be saved as a PDF through the browser's print dialog or downloaded as a CSV for a spreadsheet.

A job can be marked as applied, and later as rejected. On a phone the person swipes a job right (and right again for rejected) and left to undo; with a mouse they drag it. Every card also has a ⋯ button that does the same, and the arrow keys work on a focused job, so nothing depends on the gesture. Marked jobs are kept even after the posting is taken down, until the person removes the mark, and "My applications" shows just those. When a marked job names its real employer, other listings from that company say so: "Application in progress here" or "Rejected here before", with the job and the date applied. That only happens when the company is a named employer. Listings from recruitment agencies (spotted from a list of well-known agencies, words such as Recruitment or Staffing, and LinkedIn's or Apollo's industry) and listings that describe rather than name the employer ("A startup in London", "Confidential") aren't linked. The ⋯ menu lets the person correct either guess for a company. The CSV export includes the status, the date applied and the date rejected.

The browser can't send email on a schedule. For that, Sextant offers a download: a small GitHub Actions project, pre-filled with the person's search plan, that runs every morning on their own GitHub account and emails new jobs through Resend. It stores no job data: results go only to the person's inbox, and the only thing kept between runs is a list of opaque IDs for jobs already sent, held in GitHub's Actions cache rather than the repository. It has its own README.

Once someone has found a job worth applying for, the sidebar points them to [ScreenGuard CV](https://jimliddle.github.io/screenguard-cv/). It checks a CV against a job advert, flags requirements the CV doesn't yet prove, and can tailor the CV without adding anything untrue. It also runs in the browser with the person's own API keys.

## Hosting it

### GitHub Pages

1. Push this repository to GitHub. On a paid plan the repository can be private while the site stays public.
2. In the repository, go to Settings → Pages and set Source to GitHub Actions.
3. Push to `main`, or run "Deploy Sextant" from the Actions tab. The workflow builds the site, runs the tests and publishes the `app` folder.

Give it its own domain or subdomain, such as `sextant.example.com`, under Settings → Pages → Custom domain. Browsers share stored data between pages on the same origin, and every project site under `yourname.github.io` is one origin. Without a domain of its own, your other Pages sites could read what Sextant stores, and Sextant could read theirs.

### Netlify

Import the repository into Netlify. `netlify.toml` runs the build, publishes `app`, and sends the security policy as real HTTP headers. Netlify can also send `frame-ancestors`, which GitHub Pages can't, so other sites are blocked from embedding Sextant at the server rather than only by the page's own script.

## Working on it

```bash
npm ci                     # installs the test-only dependencies
npm test                   # builds, then runs the unit tests
npm run serve              # serves the app at http://localhost:8080
python3 test/e2e/run.py    # browser test; needs npm run serve, Playwright and Chrome
```

`npm run build` copies the shared code in `core` into the app and the email kit, then packages the kit into `app/kit` so the site can offer it as a download. The generated folders are gitignored.

| Folder | Contents |
|---|---|
| `app` | The website: the app, the privacy and "how it came about" pages, styles, scripts and the self-hosted font |
| `core` | Code shared by the app and the kit: search plan rules, experience and industry mappings, the Apify, HasData and Apollo clients, a small MCP client, duplicate detection, and the "what's new" logic |
| `kit` | The email alerts project people download |
| `test` | Unit tests, an MCP test against a server built with the official SDK, and the browser test |

## How data is protected

### Storage

When someone first opens Sextant they choose what it keeps, and they can change it later.

| Choice | Saved on the device | API keys |
|---|---|---|
| Nothing | Nothing | Held in memory, gone when the tab closes |
| My search, not my keys (default) | Search plan and results | Held in memory, gone when the tab closes |
| Everything, encrypted | A single encrypted record | Inside the encrypted record |

The encrypted option derives a key from the person's passphrase with PBKDF2-HMAC-SHA256 (600,000 iterations and a random 16-byte salt). It then encrypts with AES-256-GCM, using a new 12-byte IV for every save. The key can't be exported from the browser's crypto API and is never written anywhere. A wrong passphrase, or data that has been altered, fails to decrypt.

Sextant locks after 15 minutes without activity; the limit is adjustable. Locking discards the key, the decrypted data and everything the page was showing, including the search plan fields. Browsers slow down timers in background tabs, so the idle check also runs whenever the tab becomes visible again.

"Clear keys" removes the keys at once. "Clear results" removes jobs and the record of which have been seen, but keeps jobs marked as applied or rejected. "Clear data", in the header on every screen of the app, deletes Sextant's database, which is the only place it stores anything (it uses no cookies, local storage or service worker). On the lock screen, "Forgot it?" deletes the saved data so the person can start again.

### More than one tab

Each change to the storage settings carries an ID. Before saving, a tab checks that the stored ID still matches its own. If another tab has switched mode, changed the passphrase or deleted everything, the stale tab clears what it holds and asks to be reloaded rather than writing over the newer settings. Tabs also tell each other about changes as they happen, so a deletion in one tab takes the others straight back to setup.

### The page itself

- The Content Security Policy only allows scripts, styles and fonts from the site itself. Network requests can only go to `api.apify.com`, `mcp.hasdata.com` and `api.apollo.io`. There is no analytics, tracking, CDN or third-party font.
- Trusted Types are enforced, and the code never builds HTML from strings. Job titles and descriptions come from scraped pages, so they are always inserted as plain text. A job link is only rendered if it's an absolute `https` address.
- Stored data is validated field by field when it's loaded, so corrupted or tampered records can't break the page.
- CSV exports are built in the browser. Any cell starting with `=`, `+`, `-` or `@`, even after leading spaces, gets an apostrophe in front so spreadsheet apps treat it as text, not a formula. A scraped job title can't run anything when the file is opened.
- The app won't display inside another site's frame. On GitHub Pages this is done by the page's own script, because Pages can't send the header that does it.
- API keys travel only in request headers, never in URLs. Outbound links send no referrer.
- Search plans are cleaned before use: lengths are capped, at most 10 searches run (counting each comma-separated role as one), and Indeed domains and Apify actor names must match an allowed pattern.

### What it can't protect against

Someone using the browser while Sextant is unlocked can see what it shows. So can a browser extension that has permission to read every page. A short passphrase can be guessed by someone who copies the browser's files, since PBKDF2 slows guessing down but doesn't stop it. Deleting data removes it from the browser's database, but the browser may leave traces on disk until that space is reused; full-disk encryption on the device covers this.

### The email kit

The kit has no npm dependencies, so a run downloads nothing beyond GitHub's own actions, which are pinned to exact commits. The workflow can only read its repository; it never writes to it. Job listings go straight into the email and aren't stored or published anywhere. Between runs the kit keeps only a list of jobs it has already sent, as opaque IDs with dates, in GitHub's Actions cache, which GitHub deletes after 7 days without use. Keys and the email address are GitHub secrets, and the download never contains keys.

### Scraping

Apify and HasData collect public job listings from Indeed and LinkedIn automatically, which is scraping. They do it logged out, through each person's own account with them. Apollo.io supplies job postings from its own data through its official API. Sextant itself collects nothing: it sends each person's searches to the services they choose and shows the results in their browser, and neither the site nor the email kit stores or republishes listings. The privacy page says this in plain terms, along with the fact that LinkedIn's and Indeed's terms prohibit scraping.

## Before you launch

Sextant's MCP client is tested against a server built with the official MCP SDK, but it hasn't been confirmed that HasData's real server accepts requests from a browser. The same goes for Apollo.io, and there are reports of Apollo refusing browser requests. Its company search also appears to need a paid Apollo plan or a free account registered with a work email. If either refuses them, Sextant tells the person to switch that source to Apify. The email kit isn't affected because it runs on a server.

The Apify actors used (`curious_coder/linkedin-jobs-scraper` and `misceres/indeed-scraper`) are maintained by third parties. If one changes the fields it returns, the mapping in `core/normalize.js` needs updating. Each person pays Apify for their own results, and a search that's still running when its tab is closed keeps running, and costing, on Apify.

The interface uses Schibsted Grotesk, self-hosted under the SIL Open Font License (`app/fonts/OFL-LICENSE.txt`).
