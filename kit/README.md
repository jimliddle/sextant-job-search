# Sextant email alerts

This project runs your Sextant search plan once a day on your own GitHub account and emails you any jobs you haven't been sent before.

It all runs in your GitHub account. Your API keys and email address are stored there as secrets, and Sextant never sees them. The kit stores no job data: results go only to your inbox. The one thing it keeps between runs is a list of jobs it has already sent, as opaque IDs, in GitHub's temporary Actions cache rather than in your repository.

## What you need

| Service | What it's for | Cost |
|---|---|---|
| GitHub | Runs the daily search with GitHub Actions | The free allowance is far more than this needs |
| [Apify](https://console.apify.com/sign-up) | Indeed, LinkedIn and Google Jobs, unless you use HasData or Apollo.io for those | Paid per result from your Apify credit |
| [HasData](https://app.hasdata.com/sign-up) | Indeed, only if `indeed.provider` is `"hasdata"` | Free for about 100 Indeed requests a month |
| [Apollo.io](https://app.apollo.io/#/signup) | LinkedIn, only if `linkedin.provider` is `"apollo"` | About 11 Apollo credits per search; needs a paid plan or a free account on a work email |
| [Resend](https://resend.com/signup) | Sending the email | Free tier |

In Apify, open [curious_coder/linkedin-jobs-scraper](https://apify.com/curious_coder/linkedin-jobs-scraper) once and accept its terms. Do the same for [misceres/indeed-scraper](https://apify.com/misceres/indeed-scraper) if you search Indeed through Apify, and for [memo23/google-jobs-scraper](https://apify.com/memo23/google-jobs-scraper) if you search Google Jobs.

Resend will only send from a domain you've verified with them. While you're testing, you can send from `onboarding@resend.dev`, but only to the address you signed up to Resend with.

## Setting it up

1. Create a repository on GitHub (private is best) and upload everything in this folder. Include the hidden `.github` folder, because that's where the schedule lives. From a terminal:
   ```bash
   cd sextant-email-alerts
   git init && git add . && git commit -m "Sextant email alerts"
   gh repo create sextant-email-alerts --private --source . --push
   ```
2. In the repository, open Settings → Secrets and variables → Actions, and add these secrets:

   | Secret | Value |
   |---|---|
   | `APIFY_TOKEN` | Needed if you use Apify, including for Google Jobs. [Get it here](https://console.apify.com/settings/integrations). A token made just for this, with an expiry date, is safest. |
   | `HASDATA_API_KEY` | Only needed if you use HasData for Indeed. It's on your [HasData dashboard](https://app.hasdata.com/). |
   | `APOLLO_API_KEY` | Only needed if you use Apollo.io for LinkedIn. [How to create one](https://docs.apollo.io/docs/create-api-key); a scoped key needs `mixed_companies/search` and `organizations/job_postings`. |
   | `RESEND_API_KEY` | Your Resend API key, from the [API keys page](https://resend.com/api-keys) |
   | `EMAIL_TO` | Where alerts should go. Separate several addresses with commas. |
   | `EMAIL_FROM` | The sender, for example `Sextant <alerts@yourdomain.com>` |

3. Open the Actions tab, choose "Sextant email alerts" and click "Run workflow". From then on it runs every day at 06:41 UTC.

The first run counts every match as new, so the first email is the longest. It lists at most 40 jobs. Each email has an "Open Sextant" button that takes you back to the site you downloaded the kit from.

## How it remembers what it has sent

After each run the kit saves a short list of the jobs it has emailed, as opaque IDs with the date each was first seen, in GitHub's Actions cache. The next run reads it back so you're never sent the same job twice. Nothing is written to your repository.

GitHub deletes a cache that hasn't been used for 7 days. A daily run keeps it alive, but if you pause the alerts for longer than a week, the next email treats every matching job as new.

## Changing the search

Edit `config/search.json`, or change your plan in Sextant and download the kit again.

| Field | What it does |
|---|---|
| `searches` | Up to 10 `{ "keywords", "location" }` pairs. Use `"Remote"` as the location for remote jobs. |
| `refine.experience` | Experience levels: any of `internship`, `entry`, `associate`, `mid_senior`, `director`, `executive`. LinkedIn applies these itself. |
| `refine.industries` | Industries, such as `software`, `it_services`, `financial`, `health`, `marketing`. LinkedIn and Apollo.io filter by the hiring company's industry; Indeed and Google Jobs get the industry's words added to their search. The full list is in `scripts/lib/core/refine.js`. |
| `refine.excludeSeniorTitles` | `true` leaves out jobs with Senior, Sr, Lead, Principal, Director, Head of, VP, Chief or Enterprise in the title |
| `filters.excludeTitleWords` | Skips jobs whose title contains any of these words |
| `filters.excludeCompanies` | Skips these companies |
| `filters.includeAny` | If set, keeps only jobs that mention at least one of these words |
| `filters.maxAgeDays` | Ignores postings older than this many days. Google Jobs uses it as its date filter too. |
| `indeed.provider` | `"apify"` or `"hasdata"` |
| `linkedin.provider` | `"apify"` or `"apollo"` |
| `linkedin.apolloCompaniesPerSearch` | With Apollo, how many hiring companies to check per search (each costs a credit) |
| `google.enabled` | `true` to also search Google Jobs through Apify. It covers company careers pages and other job sites; jobs found on more than one site are sent once. |
| `google.maxResultsPerSearch` | The most Google Jobs results per search |
| `indeed.country`, `indeed.domain` | Which country to search, such as `GB` and `uk.indeed.com`. Google Jobs uses the same country. |
| `indeed.maxResultsPerSearch`, `linkedin.maxResultsPerSearch` | The most results to fetch per search. This also caps what Apify charges. |
| `linkedin.postedWithinDays` | Only LinkedIn jobs posted in the last this-many days |
| `linkedin.remoteOnly` | Only remote LinkedIn jobs |
| `apify.indeedActor`, `apify.linkedinActor`, `apify.googleActor` | Use different Apify actors, written as `owner~name` |
| `email.maxJobsInEmail` | The most jobs listed in one email |
| `email.sendWhenNoNewJobs` | Sends an email even on days with nothing new |
| `email.appUrl` | The Sextant address the email's "Open Sextant" button links to |

To change the time it runs, edit the `cron` line in `.github/workflows/sextant.yml`. GitHub reads it in UTC; `41 6 * * 1` would run on Mondays only.

## Security and privacy

Your keys exist only as GitHub secrets. They're handed to the single step that needs them and are never written to a file or printed in the log.

The workflow can only read your repository; it never writes to it. There are no npm packages to install, and the GitHub actions it uses are pinned to exact versions, so nothing unexpected is downloaded at run time.

The kit doesn't store or publish job listings anywhere. They go straight into the email to the addresses in `EMAIL_TO`. Job titles and descriptions come from scraped pages, so the email escapes them and only uses `https` links.

If Indeed, LinkedIn or Google Jobs can't be reached, results from the others are still emailed, and the email says which source failed.

## Trying it locally

```bash
npm run mock    # uses the sample data in test/fixtures; no API calls, no email sent
```

The email it would have sent is saved in `out/email-preview.html`. To test with real searches but without sending email, run `APIFY_TOKEN=… DRY_RUN=1 npm run fetch`.

## Scraping

Apify and HasData collect public job listings from Indeed, LinkedIn and Google Jobs automatically, which is known as scraping. LinkedIn's and Google's terms of service prohibit it. The actors read public pages without logging in, but using them is at your own risk. Apollo.io is different: it supplies job postings from its own company data through its official API.
