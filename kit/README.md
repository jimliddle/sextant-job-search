# Sextant email alerts

This project runs your Sextant search plan once a day on your own GitHub account and emails you any jobs you haven't been sent before. It can also publish a simple page listing everything it has found.

It all runs in your GitHub account. Your API keys and email address are stored there as secrets, and Sextant never sees them.

## What you need

| Service | What it's for | Cost |
|---|---|---|
| GitHub | Runs the daily search with GitHub Actions | The free allowance is far more than this needs |
| [Apify](https://console.apify.com/sign-up) | LinkedIn unless you use Apollo.io, and Indeed unless you use HasData | Paid per result from your Apify credit |
| [HasData](https://app.hasdata.com/sign-up) | Indeed, only if `indeed.provider` is `"hasdata"` | Free for about 100 Indeed requests a month |
| [Apollo.io](https://app.apollo.io/#/signup) | LinkedIn, only if `linkedin.provider` is `"apollo"` | About 11 Apollo credits per search; needs a paid plan or a free account on a work email |
| [Resend](https://resend.com/signup) | Sending the email | Free tier |

In Apify, open [curious_coder/linkedin-jobs-scraper](https://apify.com/curious_coder/linkedin-jobs-scraper) once and accept its terms. If you search Indeed through Apify, do the same for [misceres/indeed-scraper](https://apify.com/misceres/indeed-scraper).

Resend will only send from a domain you've verified with them. While you're testing, you can send from `onboarding@resend.dev`, but only to the address you signed up to Resend with.

## Setting it up

1. Create a repository on GitHub (private is fine) and upload everything in this folder. Include the hidden `.github` folder, because that's where the schedule lives. From a terminal:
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

The first run counts every match as new, so the first email is the longest. It lists at most 40 jobs.

## The results page

The `site` folder is a page listing every job found, each linking to the original posting. You can publish it in one of two ways.

On GitHub Pages, set Settings → Pages → Source to GitHub Actions, then add a variable named `DASHBOARD` with the value `pages` (under Settings → Secrets and variables → Actions → Variables). Publishing Pages from a private repository needs a paid GitHub plan. Unless your plan offers private Pages, anyone with the address can see the page.

On Netlify, import the repository. `netlify.toml` publishes the `site` folder with strict security headers, and this works with a private repository on Netlify's free plan.

Either way, add a variable named `SITE_URL` with the page's address and each email will link to it.

## Changing the search

Edit `config/search.json`, or change your plan in Sextant and download the kit again.

| Field | What it does |
|---|---|
| `searches` | Up to 10 `{ "keywords", "location" }` pairs. Use `"Remote"` as the location for remote jobs. |
| `refine.experience` | Experience levels: any of `internship`, `entry`, `associate`, `mid_senior`, `director`, `executive`. LinkedIn applies these itself. |
| `refine.industries` | Industries, such as `software`, `it_services`, `financial`, `health`, `marketing`. LinkedIn and Apollo.io filter by the hiring company's industry; Indeed gets the industry's words added to its search. The full list is in `scripts/lib/core/refine.js`. |
| `refine.excludeSeniorTitles` | `true` leaves out jobs with Senior, Sr, Lead, Principal, Director, Head of, VP, Chief or Enterprise in the title |
| `filters.excludeTitleWords` | Skips jobs whose title contains any of these words |
| `filters.excludeCompanies` | Skips these companies |
| `filters.includeAny` | If set, keeps only jobs that mention at least one of these words |
| `filters.maxAgeDays` | Ignores postings older than this many days |
| `indeed.provider` | `"apify"` or `"hasdata"` |
| `linkedin.provider` | `"apify"` or `"apollo"` |
| `google.enabled` | `true` to also search Google Jobs through Apify (uses `APIFY_TOKEN`). It covers company careers pages and other job sites; jobs found on more than one site are shown once. |
| `google.maxResultsPerSearch` | The most Google Jobs results per search |
| `apify.googleActor` | The Google Jobs actor, `memo23~google-jobs-scraper` by default |
| `linkedin.apolloCompaniesPerSearch` | With Apollo, how many hiring companies to check per search (each costs a credit) |
| `indeed.country`, `indeed.domain` | Which Indeed site to search, such as `GB` and `uk.indeed.com` |
| `indeed.maxResultsPerSearch`, `linkedin.maxResultsPerSearch` | The most results to fetch per search. This also caps what Apify charges. |
| `linkedin.postedWithinDays` | Only LinkedIn jobs posted in the last this-many days |
| `linkedin.remoteOnly` | Only remote LinkedIn jobs |
| `apify.indeedActor`, `apify.linkedinActor` | Use different Apify actors, written as `owner~name` |
| `email.maxJobsInEmail` | The most jobs listed in one email |
| `email.sendWhenNoNewJobs` | Sends an email even on days with nothing new |
| `retention.keepOnSiteDays` | How long a job stays on the results page after it's taken down |

To change the time it runs, edit the `cron` line in `.github/workflows/sextant.yml`. GitHub reads it in UTC; `41 6 * * 1` would run on Mondays only.

## Security

Your keys exist only as GitHub secrets. They're handed to the single step that needs them and are never written to a file or printed in the log.

The workflow starts with no permissions. The search job can only write to this repository, to save the job list, and the results page job can only publish to Pages. There are no npm packages to install, and the GitHub actions it uses are pinned to exact versions, so nothing unexpected is downloaded at run time.

Job titles and descriptions come from scraped pages. The email escapes them, the results page shows them as plain text, and only `https` links are used.

If Indeed or LinkedIn can't be reached, the results from the other site are still saved and emailed, and the email says which site failed.

## Trying it locally

```bash
npm run mock    # uses the sample data in test/fixtures; no API calls, no email sent
npm run serve   # shows the results page at http://localhost:8000
```

To test with real searches but without sending email, run `APIFY_TOKEN=… DRY_RUN=1 npm run fetch`.

LinkedIn's terms of service prohibit scraping. The Apify actors read public job pages without logging in, but using them is at your own risk.
