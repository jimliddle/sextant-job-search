# End-to-end test in real Chrome. Apify and HasData are mocked at the network layer.
# Usage: python3 test/e2e/run.py  (expects `python3 -m http.server 8080 --directory app` running)
import json, io, zipfile, sys, re, pathlib
from playwright.sync_api import sync_playwright, expect

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIX = ROOT / "kit/test/fixtures"
URL = "http://localhost:8080/"
OUT = pathlib.Path("/tmp/sextant-shots"); OUT.mkdir(exist_ok=True)
TOKEN = "apify_api_TESTSECRET123"
linkedin = json.loads((FIX / "linkedin-apify.json").read_text())
indeed = json.loads((FIX / "indeed-apify.json").read_text())
indeed.append({"positionName": '<img src=x onerror="window.__xss=1">Platform Lead', "company": "<b>Evil</b>", "location": "London",
               "url": "https://uk.indeed.com/viewjob?jk=xss000000001", "postedAt": "1 day ago"})
indeed.append({"positionName": "JS link", "company": "X", "url": "javascript:alert(1)"})
linkedin.append({"title": '=HYPERLINK("https://evil.test","Apply now")', "companyName": "Formula Ltd", "location": "London",
                 "link": "https://www.linkedin.com/jobs/view/4099999999", "postedAtRelative": "1 day ago"})
CORS = {"access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json"}
calls = {"apify": [], "hasdata": []}
flags = {}

def apify(route):
    req = route.request
    if req.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS)
    auth = req.headers.get("authorization", "")
    calls["apify"].append((req.method, req.url, auth))
    if auth != f"Bearer {TOKEN}":
        return route.fulfill(status=401, headers=CORS, body=json.dumps({"error": {"message": "bad token"}}))
    if req.url.endswith("/v2/users/me"):
        return route.fulfill(headers=CORS, body=json.dumps({"data": {"username": "tester"}}))
    if "/runs" in req.url and req.method == "POST":
        calls.setdefault("apify_bodies", []).append((req.url, req.post_data or ""))
        ds = "ds-li" if "linkedin" in req.url else "ds-in"
        return route.fulfill(headers=CORS, body=json.dumps({"data": {"id": "run-" + ds, "status": "SUCCEEDED", "defaultDatasetId": ds}}))
    if "/datasets/ds-li/items" in req.url:
        if flags.get("marks"):  # more jobs at the same company, an agency and an unnamed employer
            extra = [
                {"title": "Engineering Manager", "companyName": "Monzo", "location": "London", "link": "https://www.linkedin.com/jobs/view/4300000001", "postedAtRelative": "2 days ago"},
                {"title": "Sales Executive", "companyName": "Hays", "location": "London", "link": "https://www.linkedin.com/jobs/view/4300000002", "postedAtRelative": "1 day ago"},
                {"title": "Account Manager", "companyName": "Hays", "location": "Leeds", "link": "https://www.linkedin.com/jobs/view/4300000003", "postedAtRelative": "1 day ago"},
                {"title": "Founding Engineer", "companyName": "A startup in London", "location": "London", "link": "https://www.linkedin.com/jobs/view/4300000004", "postedAtRelative": "3 days ago"},
            ]
            return route.fulfill(headers=CORS, body=json.dumps(linkedin + extra))
        if flags.get("li_changed"):  # the actor renamed its fields
            return route.fulfill(headers=CORS, body=json.dumps([{"job_name": "X", "job_link": f"https://www.linkedin.com/jobs/view/88888{i}"} for i in range(6)]))
        return route.fulfill(headers=CORS, body=json.dumps(linkedin))
    if "/datasets/ds-in/items" in req.url:
        return route.fulfill(headers=CORS, body=json.dumps(indeed))
    route.fulfill(status=404, headers=CORS, body="{}")

def hasdata(route):
    req = route.request
    if req.method == "OPTIONS":
        return route.fulfill(status=204, headers={**CORS, "access-control-expose-headers": "mcp-session-id"})
    if req.method == "DELETE":
        return route.fulfill(status=200, headers=CORS, body="")
    msg = json.loads(req.post_data or "{}")
    calls["hasdata"].append(msg.get("method"))
    h = {**CORS, "mcp-session-id": "s1", "access-control-expose-headers": "mcp-session-id"}
    if "id" not in msg:
        return route.fulfill(status=202, headers=h, body="")
    if msg["method"] == "initialize":
        result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "fake", "version": "1"}}
    elif msg["method"] == "tools/list":
        result = {"tools": [{"name": "hasdata_indeed_listing_getJobListings", "inputSchema": {"type": "object"}}]}
    else:
        jobs = [{"title": "Design Systems Lead", "company": "Octopus", "location": "London", "url": "https://uk.indeed.com/viewjob?jk=hd0000000001", "isoDate": "2026-11-26T09:00:00Z", "details": ["Full-time"]}]
        if calls["hasdata"].count("tools/call") >= 2:
            jobs.append({"title": "Accessibility Lead", "company": "Wise", "location": "London", "url": "https://uk.indeed.com/viewjob?jk=hd0000000002", "isoDate": "2026-11-27T07:00:00Z"})
        result = {"content": [{"type": "text", "text": json.dumps({"json": {"jobs": jobs, "pagination": {}}})}]}
    body = "event: message\ndata: " + json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}) + "\n\n"
    route.fulfill(status=200, headers={**h, "content-type": "text/event-stream"}, body=body)

APOLLO_KEY = "apollo_TESTKEY"
def apollo(route):
    req = route.request
    if req.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS)
    calls.setdefault("apollo", []).append((req.method, req.url, req.headers.get("x-api-key")))
    if req.headers.get("x-api-key") != APOLLO_KEY:
        return route.fulfill(status=401, headers=CORS, body=json.dumps({"error": "Invalid access credentials."}))
    if req.url.endswith("/auth/health"):
        return route.fulfill(headers=CORS, body=json.dumps({"healthy": True, "is_logged_in": True}))
    if "/mixed_companies/search" in req.url:
        return route.fulfill(headers=CORS, body=json.dumps({"organizations": [{"id": "5e66b6381e05b4008c8331b8", "name": "Octopus Energy"}, {"id": "5e66b6381e05b4008c8331b9", "name": "Example Ltd"}]}))
    if "5e66b6381e05b4008c8331b8/job_postings" in req.url:
        return route.fulfill(headers=CORS, body=json.dumps({"organization_job_postings": [
            {"id": "a", "title": "Senior Designer", "url": "https://www.linkedin.com/jobs/view/4100000001", "city": "London", "state": None, "country": "United Kingdom", "posted_at": "2026-11-25T00:00:00Z"},
            {"id": "b", "title": "Finance Manager", "url": "https://www.linkedin.com/jobs/view/4100000002", "country": "United Kingdom"}]}))
    return route.fulfill(headers=CORS, body=json.dumps({"organization_job_postings": [
        {"id": "c", "title": "Product Designer", "url": "https://careers.example.com/jobs/123", "city": "Leeds", "country": "United Kingdom", "posted_at": "2026-11-26T00:00:00Z"}]}))

def idb(page):
    return page.evaluate("""() => new Promise((res) => {
      const r = indexedDB.open('sextant'); r.onsuccess = () => { const db = r.result;
        if (!db.objectStoreNames.contains('kv')) { db.close(); return res({}); }
        const t = db.transaction('kv'); const s = t.objectStore('kv'); const out = {};
        const keysReq = s.getAllKeys(); keysReq.onsuccess = () => { const ks = keysReq.result; let n = ks.length; if (!n) { db.close(); res(out); }
          ks.forEach(k => { const g = s.get(k); g.onsuccess = () => { const v = g.result;
            out[k] = JSON.stringify(v, (key, val) => val instanceof Uint8Array ? 'bytes:' + new TextDecoder('latin1').decode(val) : val);
            if (--n === 0) { db.close(); res(out); } }; }); }; }; })""")

def check(cond, label):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond: check.failed += 1
check.failed = 0

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome")
    ctx = b.new_context(viewport={"width": 1280, "height": 900}, accept_downloads=True)
    ctx.route("https://api.apify.com/**", apify)
    ctx.route("https://mcp.hasdata.com/**", hasdata)
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: m.type in ("error", "warning") and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append("PAGEERROR " + str(e)))

    page.goto(URL)
    expect(page.locator("#view-setup")).to_be_visible()
    page.screenshot(path=str(OUT / "1-setup.png"), full_page=True)

    # Validation
    page.click("#setup-go")
    check("Apify" in page.locator("#setup-error").inner_text(), "setup asks for Apify token")

    # Vault setup
    page.check("input[name=setup-mode][value=vault]")
    page.fill("#setup-pass1", "short")
    page.fill("#setup-apify", TOKEN)
    page.fill("#setup-keywords", "Senior Software Engineer")
    page.fill("#setup-location", "London")
    page.select_option("#setup-country", "GB")
    page.click("#setup-go")
    check("10 characters" in page.locator("#setup-error").inner_text(), "weak passphrase rejected")
    page.fill("#setup-pass1", "harbour lights at dawn 42")
    page.fill("#setup-pass2", "harbour lights at dawn 42")
    page.click("#setup-go")
    expect(page.locator("#view-app")).to_be_visible(timeout=15000)
    expect(page.locator("#jobs .job").first).to_be_visible(timeout=15000)
    page.wait_for_timeout(600)
    n = page.locator("#jobs .job").count()
    check(n >= 6, f"results rendered ({n})")
    check(page.evaluate("window.__xss") is None and page.locator("#jobs img, #jobs b").count() == 0, "hostile job text rendered as text")
    check(page.locator("#jobs a.title[href^='javascript']").count() == 0, "javascript: link dropped")
    hrefs = page.eval_on_selector_all("#jobs a.title", "els => els.map(e => [e.href, e.target, e.rel])")
    check(all(h.startswith("https://") and t == "_blank" and "noopener" in r and "noreferrer" in r for h, t, r in hrefs), "links are https, new tab, noopener noreferrer")
    check(any("Bearer " + TOKEN == c[2] for c in calls["apify"]), "Apify called with bearer token header")
    check(all("token=" not in c[1] for c in calls["apify"]), "token never placed in URL")
    page.wait_for_timeout(3500)
    page.screenshot(path=str(OUT / "2-results.png"))
    sg = page.locator("#link-screenguard")
    check(sg.get_attribute("href") == "https://jimliddle.github.io/screenguard-cv/" and sg.get_attribute("target") == "_blank" and sg.get_attribute("rel") == "noopener noreferrer", "ScreenGuard CV link opens safely in a new tab")
    page.locator("#apply-title").scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    page.screenshot(path=str(OUT / "11-screenguard.png"))

    store = idb(page)
    check(set(store) == {"meta", "vault"}, f"vault mode stores only meta+vault ({sorted(store)})")
    check(TOKEN not in json.dumps(store) and "Senior Software" not in json.dumps(store), "nothing readable in IndexedDB")

    # Lock / unlock
    page.click("#btn-lock")
    expect(page.locator("#view-locked")).to_be_visible()
    check(page.locator("#jobs .job").count() == 0, "results cleared from page on lock")
    check(page.input_value("#f-exclude") == "" and page.locator("#searches input").count() == 0, "plan values cleared from page on lock")
    page.reload()
    expect(page.locator("#view-locked")).to_be_visible()
    page.screenshot(path=str(OUT / "3-locked.png"))
    page.fill("#unlock-pass", "wrong passphrase here")
    page.click("#unlock-go")
    expect(page.locator("#unlock-error")).to_be_visible(timeout=10000)
    check("didn't unlock" in page.locator("#unlock-error").inner_text(), "wrong passphrase rejected")
    page.fill("#unlock-pass", "harbour lights at dawn 42")
    page.click("#unlock-go")
    expect(page.locator("#view-app")).to_be_visible(timeout=10000)
    check(page.locator("#jobs .job").count() == n, "results restored after unlock")
    check(page.locator(".job.is-new").count() == 0, "jobs already seen are not new after unlocking")
    check(page.locator(".job .found").count() == n and "Found today" in page.locator(".job .found").first.inner_text(), "older jobs say when they were found")
    check("0 new since you last looked" in page.locator("#summary").inner_text(), "summary counts new since last looked")

    # Second search finds nothing new, switch Indeed to HasData (MCP, SSE response)
    page.select_option("#s-indeed-provider", "hasdata")
    page.click("#btn-keys")
    page.fill("#k-hasdata", "hd_key")
    page.click("#k-save")
    page.click("#run")
    expect(page.locator("#run")).to_have_text("Run search", timeout=15000)
    check(calls["hasdata"][:3] == ["initialize", "notifications/initialized", "tools/list"], f"MCP handshake ({calls['hasdata'][:4]})")
    check(page.locator("#jobs .job", has_text="Design Systems Lead").count() == 1, "HasData MCP job shown")
    check(page.locator(".job.is-new").count() == 1, "only the HasData job is new on second run")

    # Filters
    page.fill("#q", "monzo")
    check(page.locator("#jobs .job").count() == 1, "text filter")
    page.fill("#q", "")
    page.check("#new-only")
    check(page.locator("#jobs .job").count() == 1, "new only filter")
    page.uncheck("#new-only")

    # Mark all as seen
    page.click("#mark-seen")
    check(page.locator(".job.is-new").count() == 0 and page.locator("#mark-seen").count() == 0, "mark all as seen clears labels")

    # A search that finishes in a background tab stays new until it's viewed
    page.evaluate("Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })")
    page.click("#run")
    expect(page.locator("#run")).to_have_text("Run search", timeout=15000)
    page.reload()
    page.fill("#unlock-pass", "harbour lights at dawn 42")
    page.click("#unlock-go")
    expect(page.locator("#view-app")).to_be_visible(timeout=10000)
    news = page.eval_on_selector_all(".job.is-new .title", "els => els.map(e => e.textContent)")
    check(news == ["Accessibility Lead"], f"unviewed results still new after reload ({news})")
    page.wait_for_timeout(3500)
    page.screenshot(path=str(OUT / "10-mixed-labels.png"))
    page.reload()
    page.fill("#unlock-pass", "harbour lights at dawn 42")
    page.click("#unlock-go")
    expect(page.locator("#view-app")).to_be_visible(timeout=10000)
    check(page.locator(".job.is-new").count() == 0, "once viewed, they're no longer new on the next visit")

    # CSV export (filtered view) and PDF export
    expect(page.locator("#export")).to_be_visible()
    with page.expect_download() as dl:
        page.click("#btn-csv")
    check(dl.value.suggested_filename.startswith("sextant-jobs-") and dl.value.suggested_filename.endswith(".csv"), "CSV file name")
    import csv as _csv
    rows = list(_csv.reader(io.StringIO(pathlib.Path(dl.value.path()).read_text(encoding="utf-8-sig"))))
    check(rows[0][:3] == ["Title", "Company", "Location"] and len(rows) - 1 == page.locator("#jobs .job").count(), f"CSV has a row per shown job ({len(rows)-1})")
    check(any(r[0].startswith("'=HYPERLINK") for r in rows[1:]) and all(not c.lstrip().startswith(("=", "+", "-", "@")) for r in rows[1:] for c in r), "CSV cells safe for spreadsheets")
    page.fill("#q", "monzo")
    with page.expect_download() as dl:
        page.click("#btn-csv")
    rows = list(_csv.reader(io.StringIO(pathlib.Path(dl.value.path()).read_text(encoding="utf-8-sig"))))
    check(len(rows) == 2 and "Monzo" in rows[1][1], "CSV follows the current filter")
    page.fill("#q", "")

    page.evaluate("window.print = () => {}")
    page.click("#btn-pdf")
    check("Job search results" in page.locator("#print-head").inner_text(), "print header prepared")
    page.emulate_media(media="print")
    page.pdf(path=str(OUT / "results.pdf"), format="A4", print_background=False)
    page.emulate_media(media="screen")
    check((OUT / "results.pdf").stat().st_size > 5000, "PDF produced")

    # Kit download
    page.click("#btn-kit")
    page.wait_for_timeout(400)
    page.screenshot(path=str(OUT / "4b-kit.png"))
    with page.expect_download() as dl:
        page.click("#kit-download")
    data = pathlib.Path(dl.value.path()).read_bytes()
    z = zipfile.ZipFile(io.BytesIO(data))
    names = z.namelist()
    cfg = json.loads(z.read("sextant-email-alerts/config/search.json"))
    check("sextant-email-alerts/.github/workflows/sextant.yml" in names, "kit has workflow under .github")
    check(cfg["searches"][0]["keywords"] == "Senior Software Engineer" and cfg["indeed"]["domain"] == "uk.indeed.com", "kit carries the search plan")
    check(all(TOKEN not in z.read(nm).decode("latin1") and "hd_key" not in z.read(nm).decode("latin1") for nm in names), "kit contains no keys")
    check("sextant-email-alerts/scripts/lib/core/pipeline.js" in names, "kit includes shared core")
    wf = z.read("sextant-email-alerts/.github/workflows/sextant.yml").decode()
    check(not any("/site/" in nm or nm.endswith("netlify.toml") or "/state/" in nm for nm in names), "kit has no results page or stored state")
    check("contents: read" in wf and "git push" not in wf and "actions/cache/restore@" in wf and "actions/cache/save@" in wf, "kit workflow is read-only and keeps its seen record in the Actions cache")
    page.keyboard.press("Escape")

    # Switch to session mode: keys no longer stored
    page.click("#btn-privacy")
    page.wait_for_timeout(400)
    page.screenshot(path=str(OUT / "4-privacy.png"))
    page.check("input[name=privacy-mode][value=session]")
    page.click("#confirm-ok")
    page.wait_for_timeout(500)
    page.keyboard.press("Escape")
    store = idb(page)
    check(set(store) == {"meta", "plain"} and TOKEN not in json.dumps(store) and "hd_key" not in json.dumps(store), f"session mode stores plan but no keys ({sorted(store)})")
    page.reload()
    expect(page.locator("#view-app")).to_be_visible()
    check(page.locator("#run").is_disabled() and "under Keys" in page.locator("#run-hint").inner_text(), "keys gone after reload in session mode")
    check(page.locator("#jobs .job").count() > 0, "results kept in session mode")
    check(page.locator("#privacy-label").inner_text() == "Keys forgotten on close", "status chip shows mode")

    # Keys dialog: add then clear
    page.click("#btn-keys")
    page.fill("#k-apify", TOKEN)
    page.fill("#k-hasdata", "hd_key")
    page.click("#k-save")
    check(not page.locator("#run").is_disabled(), "run enabled after adding key")
    check(TOKEN not in json.dumps(idb(page)), "session key not persisted")
    page.click("#btn-keys")
    check(page.locator("#k-apify").get_attribute("type") == "password", "keys masked by default")
    page.click("#k-clear")
    page.wait_for_timeout(300)
    check(page.locator("#run").is_disabled(), "clear keys disables run")

    # Mobile + dark screenshots
    m = b.new_context(viewport={"width": 390, "height": 844}, color_scheme="dark", device_scale_factor=2)
    m.route("https://api.apify.com/**", apify)
    mp = m.new_page()
    mp.goto(URL)
    mp.screenshot(path=str(OUT / "5a-mobile-setup.png"), full_page=False)
    mp.fill("#setup-apify", TOKEN); mp.fill("#setup-keywords", "Senior Software Engineer"); mp.click("#setup-go")
    expect(mp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    mp.locator("#results-title").scroll_into_view_if_needed()
    mp.screenshot(path=str(OUT / "5b-mobile-results.png"), full_page=False)
    m.close()

    # Lock clears plan values from the page (vault-only check skipped in session mode); tampered storage
    page.evaluate("""() => new Promise((res) => { const r = indexedDB.open('sextant'); r.onsuccess = () => {
        const db = r.result; const t = db.transaction('kv', 'readwrite'); const s = t.objectStore('kv');
        const g = s.get('plain'); g.onsuccess = () => { const v = g.result;
          v.history.jobs.push({ key: 'k', title: 'Tampered', source: 'linkedin', url: 'javascript:alert(1)', tags: 'not-an-array', alsoOn: 'x', firstSeen: 'nope' });
          v.history.jobs.push({ key: 'k2', title: { evil: true }, source: 'indeed', url: 'https://x.test' });
          v.history.jobs.push({ key: 'k3', title: 'Relative link', source: 'indeed', url: '/privacy.html', active: true });
          s.put(v, 'plain'); }; t.oncomplete = () => { db.close(); res(); }; }; })""")
    page.reload()
    expect(page.locator("#view-app")).to_be_visible()
    page.check("#show-closed")
    check(page.locator("#jobs .job", has_text="Tampered").count() == 1 and page.locator("#jobs a.title[href^='javascript']").count() == 0, "tampered job shown safely, bad link dropped")
    check(page.locator("#jobs a.title", has_text="Relative link").count() == 0, "relative URL not turned into a link")
    page.uncheck("#show-closed")

    # Two tabs: a second tab must not undo changes made in the first
    tab2 = ctx.new_page()
    tab2.goto(URL)
    expect(tab2.locator("#view-app")).to_be_visible()
    page.click("#btn-privacy")
    page.check("input[name=privacy-mode][value=vault]")
    page.fill("#pass-new1", "a second long passphrase"); page.fill("#pass-new2", "a second long passphrase")
    page.click("#pass-go")
    page.wait_for_timeout(1500)
    page.keyboard.press("Escape")
    expect(tab2.locator("#view-stale")).to_be_visible(timeout=5000)
    check(tab2.locator("#jobs .job").count() == 0, "other tab cleared after mode change elsewhere")
    store = idb(page)
    check(set(store) == {"meta", "vault"}, f"other tab did not write plain data back ({sorted(store)})")
    tab2.click("#stale-reload")
    expect(tab2.locator("#view-locked")).to_be_visible()
    check(True, "reloaded tab asks for the new passphrase")

    # Delete everything in tab 1, tab 2 follows
    page.click("#btn-privacy")
    page.click("#btn-delete-all")
    page.click("#confirm-ok")
    expect(page.locator("#view-setup")).to_be_visible()
    dbs = page.evaluate("indexedDB.databases().then(d => d.map(x => x.name))")
    check("sextant" not in dbs, f"database deleted ({dbs})")
    expect(tab2.locator("#view-setup")).to_be_visible(timeout=5000)
    check(True, "other tab returned to setup after delete")
    tab2.close()

    # Nothing mode leaves no database
    page.check("input[name=setup-mode][value=none]")
    page.fill("#setup-apify", TOKEN); page.fill("#setup-keywords", "Designer")
    page.click("#setup-save")
    expect(page.locator("#view-app")).to_be_visible()
    dbs = page.evaluate("indexedDB.databases().then(d => d.map(x => x.name))")
    store = idb(page) if "sextant" in dbs else {}
    check(not store, f"'Nothing' mode writes nothing ({store})")

    # Dark desktop screenshot of results for review
    d = b.new_context(viewport={"width": 1280, "height": 900}, color_scheme="dark")
    d.route("https://api.apify.com/**", apify)
    dp = d.new_page(); dp.goto(URL)
    dp.fill("#setup-apify", TOKEN); dp.fill("#setup-keywords", "Senior Software Engineer"); dp.click("#setup-go")
    expect(dp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    dp.screenshot(path=str(OUT / "6-results-dark.png"))
    d.close()

    # HasData only: no Apify token needed when LinkedIn is off
    hctx = b.new_context(viewport={"width": 1280, "height": 900})
    apify_calls_before = len(calls["apify"])
    hctx.route("https://api.apify.com/**", apify)
    hctx.route("https://mcp.hasdata.com/**", hasdata)
    hp = hctx.new_page()
    hp.goto(URL)
    hp.click("label:has(input[name=setup-provider][value=hasdata])")
    check(hp.locator("#setup-hasdata-field").is_visible() and hp.locator("#setup-apify-field").is_visible(), "HasData chosen: both keys shown while LinkedIn is on")
    hp.fill("#setup-hasdata", "hd_key"); hp.fill("#setup-keywords", "Designer")
    hp.click("#setup-go")
    check("LinkedIn" in hp.locator("#setup-error").inner_text(), "error explains LinkedIn needs Apify")
    hp.uncheck("#setup-linkedin")
    check(not hp.locator("#setup-apify-field").is_visible(), "Apify field hidden for HasData-only")
    hp.screenshot(path=str(OUT / "12-hasdata-only-setup.png"), full_page=True)
    hp.click("#setup-go")
    expect(hp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    check(hp.locator("#jobs .job", has_text="Design Systems Lead").count() == 1, "HasData-only search returns Indeed jobs")
    check(len(calls["apify"]) == apify_calls_before, "HasData-only search makes no Apify calls")
    check(not hp.locator("#s-linkedin").is_checked() and not hp.locator("#run").is_disabled(), "plan has LinkedIn off and Run stays available")
    hp.check("#s-linkedin")
    check(hp.locator("#run").is_disabled() and "LinkedIn with Apify needs an Apify token" in hp.locator("#run-hint").inner_text(), "turning LinkedIn on asks for an Apify token")
    hctx.close()

    # Apollo.io for LinkedIn, HasData for Indeed: no Apify token at all
    actx = b.new_context(viewport={"width": 1280, "height": 900})
    apify_before = len(calls["apify"])
    actx.route("https://api.apify.com/**", apify)
    actx.route("https://mcp.hasdata.com/**", hasdata)
    actx.route("https://api.apollo.io/**", apollo)
    ap = actx.new_page()
    aerrs = []
    ap.on("console", lambda m: m.type == "error" and aerrs.append(m.text))
    ap.goto(URL)
    check("Your job search, kept on your device" not in ap.locator("#view-setup").inner_text() and ap.locator("#view-setup h1.sr").count() == 1 and "configured below" in ap.locator(".lede").inner_text() and ap.locator(".lede a[href='https://github.com/jimliddle/sextant-job-search']").count() == 1, "setup intro has no heading and links to the repo")
    ap.click("label:has(input[name=setup-provider][value=hasdata])")
    ap.click("label:has(input[name=setup-li-provider][value=apollo])")
    check(not ap.locator("#setup-apify-field").is_visible() and ap.locator("#setup-apollo-field").is_visible() and ap.locator("#setup-hasdata-field").is_visible(), "HasData + Apollo: only those two key fields shown")
    links = ap.eval_on_selector_all("#view-setup a[target=_blank]", "els => els.map(e => e.href)")
    check(all(u in links for u in ["https://app.hasdata.com/sign-up", "https://app.apollo.io/#/signup", "https://docs.apollo.io/docs/create-api-key"]), "setup links to provider sign-up and key pages")
    ap.fill("#setup-hasdata", "hd_key"); ap.fill("#setup-keywords", "Designer")
    ap.click("#setup-go")
    check("Apollo.io API key" in ap.locator("#setup-error").inner_text(), "missing Apollo key is named")
    ap.fill("#setup-apollo", APOLLO_KEY)
    ap.screenshot(path=str(OUT / "13-apollo-setup.png"), full_page=True)
    ap.click("#setup-go")
    expect(ap.locator("#jobs .job", has_text="Senior Designer")).to_be_visible(timeout=15000)
    check(ap.locator("#jobs .job", has_text="Product Designer").count() == 1 and ap.locator("#jobs .job", has_text="Finance Manager").count() == 0, "Apollo results filtered by job title")
    via = ap.eval_on_selector_all("#jobs .job", "els => els.map(e => e.querySelector('.title').textContent + ' | ' + e.querySelector('.via').textContent)")
    check("Senior Designer | via LinkedIn" in via and "Product Designer | via Apollo.io" in via, f"Apollo results labelled by where they link ({via})")
    check(len(calls["apify"]) == apify_before, "no Apify calls when Apify isn't chosen")
    check(any(m == "POST" and "mixed_companies/search" in u and k == APOLLO_KEY for m, u, k in calls.get("apollo", [])), "Apollo called with x-api-key header")
    check("Apollo credits" in ap.locator("#run-hint").inner_text(), "run hint shows Apollo credit estimate")
    check(ap.input_value("#s-linkedin-provider") == "apollo" and ap.locator("#s-linkedin-companies-field").is_visible(), "plan shows Apollo options")
    ap.screenshot(path=str(OUT / "14-apollo-results.png"))
    # Clear data from the header
    ap.click("#btn-clear-data")
    ap.click("#confirm-ok")
    expect(ap.locator("#view-setup")).to_be_visible()
    check("sextant" not in ap.evaluate("indexedDB.databases().then(d => d.map(x => x.name))"), "header Clear data deletes the database")
    # About and privacy pages
    ap.goto(URL + "about.html")
    check("How did Sextant come about?" in ap.locator("h1").inner_text() and ap.locator("a[href='https://github.com/jimliddle/screenguard-cv']").count() == 1, "about page with repo links")
    ap.goto(URL + "privacy.html")
    body = ap.locator("main").inner_text()
    check("api.apollo.io" in body and "Email alerts don't work if you use this site" in body, "privacy page mentions Apollo and email alerts")
    check("This is known as scraping" in body and "The kit stores no job data" in body and "never stores or republishes job listings" in body, "privacy page explains scraping and that nothing is stored or republished")
    check(not aerrs, f"no console errors in Apollo flow {aerrs[:3]}")
    actx.close()

    # Refine: experience level and industry reach each source
    rctx = b.new_context(viewport={"width": 1280, "height": 900})
    rctx.route("https://api.apify.com/**", apify)
    rp = rctx.new_page()
    rp.goto(URL)
    rp.fill("#setup-apify", TOKEN); rp.fill("#setup-keywords", "Account Executive"); rp.fill("#setup-location", "London")
    rp.click("#setup-exp label:has(input[value=entry])")
    rp.click("#setup-exp label:has(input[value=associate])")
    check(rp.locator("#setup-senior").is_checked(), "choosing only junior levels ticks 'Leave out senior titles'")
    rp.select_option("#setup-industry", "software")
    rp.select_option("#setup-country", "GB")
    rp.locator("#setup-exp").scroll_into_view_if_needed()
    rp.screenshot(path=str(OUT / "17-refine-setup.png"))
    before = len(calls.get("apify_bodies", []))
    rp.click("#setup-go")
    expect(rp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    bodies = calls["apify_bodies"][before:]
    li_body = next(json.loads(b_) for u, b_ in bodies if "linkedin" in u)
    in_body = next(json.loads(b_) for u, b_ in bodies if "indeed" in u)
    li_url = li_body["urls"][0]
    check("f_E=2%2C3" in li_url and "f_I=4" in li_url, f"LinkedIn search link carries experience and industry ({li_url})")
    check(in_body["position"] == "Account Executive (software OR SaaS)" and in_body["country"] == "GB", f"Indeed search includes industry words ({in_body['position']})")
    titles = rp.eval_on_selector_all("#jobs .job .title", "els => els.map(e => e.textContent)")
    check(titles and not any(t.lower().startswith(("senior", "sr")) or "Lead" in t.split() for t in titles), f"senior titles left out ({titles})")
    check(set(rp.eval_on_selector_all("#r-exp input:checked", "els => els.map(e => e.value)")) == {"entry", "associate"} and rp.eval_on_selector_all("#r-ind input:checked", "els => els.map(e => e.value)") == ["software"] and rp.locator("#r-senior").is_checked(), "plan shows the chosen refinements")
    check("LinkedIn applies experience level and industry itself" in rp.locator("#refine-note").inner_text(), "refine note explains per-source handling")
    rp.click("#r-ind label:has(input[value=it_services])")
    rp.wait_for_timeout(300)
    check("information technology" not in rp.locator("#refine-note").inner_text().lower() and rp.locator("#r-ind input[value=it_services]").is_checked(), "plan industry can be changed")
    rp.evaluate("window.print = () => {}")
    rp.click("#btn-pdf")
    ph = rp.locator("#print-head").inner_text()
    check("Entry level, Associate" in ph and "Software, IT services" in ph and "leaving out senior titles" in ph, "printout lists the refinements")
    rp.locator("#r-exp").scroll_into_view_if_needed()
    rp.screenshot(path=str(OUT / "18-refine-plan.png"))
    # Clear results only: plan and settings stay
    check(rp.locator("#btn-clear-results").is_visible(), "Clear results button shown when there are results")
    rp.click("#btn-clear-results")
    rp.click("#confirm-ok")
    expect(rp.locator("#empty")).to_be_visible()
    stored = idb(rp)
    plain = stored.get("plain", "")
    check(rp.locator("#jobs .job").count() == 0 and '"jobs":[]' in plain and '"seen":{}' in plain and "Account Executive" in plain, "Clear results removes jobs and seen record but keeps the plan")
    check(rp.input_value("#searches .kw") == "Account Executive" and rp.locator("#r-ind input[value=software]").is_checked(), "plan still on screen after clearing results")
    check(not rp.locator("#btn-clear-results").is_visible(), "Clear results hidden once there's nothing to clear")
    rp.click("#run")
    expect(rp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    check(rp.locator(".job.is-new").count() == rp.locator("#jobs .job").count(), "after clearing, the next search treats every job as new")
    rctx.close()

    # Google Jobs has been removed: no controls, and only Indeed and LinkedIn actors run
    gctx = b.new_context(viewport={"width": 1280, "height": 900})
    gctx.route("https://api.apify.com/**", apify)
    gp = gctx.new_page()
    gp.goto(URL)
    check(gp.locator("#setup-google, #s-google, input[name=src][value=google]").count() == 0, "no Google Jobs controls on the page")
    check("google" not in gp.content().lower().replace("fonts.google", ""), "page doesn't mention Google")
    gp.fill("#setup-apify", TOKEN); gp.fill("#setup-keywords", "Software Engineer"); gp.fill("#setup-location", "London")
    check(gp.locator("#setup-apify-why").inner_text() == "Searches Indeed and LinkedIn.", "Apify field names only Indeed and LinkedIn")
    before = len(calls.get("apify_bodies", []))
    gp.click("#setup-go")
    expect(gp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    actors = sorted(u.split("/acts/")[1].split("/")[0] for u, _ in calls["apify_bodies"][before:])
    check(actors == ["curious_coder~linkedin-jobs-scraper", "misceres~indeed-scraper"], f"only the Indeed and LinkedIn actors run ({actors})")
    check("2 Apify runs" in gp.locator("#run-hint").inner_text(), "run hint counts two Apify runs")
    gctx.close()

    # Several roles separated by commas: one search per role
    mctx = b.new_context(viewport={"width": 1280, "height": 900})
    mctx.route("https://api.apify.com/**", apify)
    mp = mctx.new_page()
    mp.goto(URL)
    check("commas" in mp.locator("#setup-keywords-hint").inner_text(), "setup explains roles can be separated by commas")
    mp.fill("#setup-apify", TOKEN); mp.fill("#setup-keywords", "Account Executive, Business Development Representative"); mp.fill("#setup-location", "London")
    before = len(calls.get("apify_bodies", []))
    mp.click("#setup-go")
    expect(mp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    bodies = [json.loads(b_) for u, b_ in calls["apify_bodies"][before:]]
    positions = sorted(x.get("position", "") for x in bodies if "position" in x)
    check(len(bodies) == 4 and positions == ["Account Executive", "Business Development Representative"], f"each role searched on Indeed and LinkedIn ({len(bodies)} runs, {positions})")
    check(mp.input_value("#searches .kw") == "Account Executive, Business Development Representative", "plan keeps the roles as typed")
    check(mp.locator("#run-hint").inner_text().startswith("2 searches. Uses 4 Apify runs"), f"run hint counts each role ({mp.locator('#run-hint').inner_text()})")
    titles = mp.eval_on_selector_all("#jobs .job .title", "els => els.map(e => e.href)")
    check(len(titles) == len(set(titles)), "a job found by both roles is shown once")
    mp.fill("#searches .kw", ", ".join(f"Role {i}" for i in range(12)))
    check("Only the first 10 roles are searched; 2 more are left out." in mp.locator("#run-hint").inner_text(), "run hint warns when roles go over the limit")
    mp.screenshot(path=str(OUT / "22-several-roles.png"))
    mctx.close()

    # Key check: a wrong key stops setup before anything is saved; Check keys reports each key
    kctx = b.new_context(viewport={"width": 1280, "height": 900})
    kctx.route("https://api.apify.com/**", apify)
    kctx.route("https://api.apollo.io/**", apollo)
    kp = kctx.new_page()
    kp.goto(URL)
    kp.fill("#setup-apify", "apify_api_WRONG"); kp.fill("#setup-keywords", "Designer")
    runs_before = sum(1 for m, u, a in calls["apify"] if "/runs" in u)
    kp.click("#setup-go")
    expect(kp.locator("#setup-error")).to_be_visible(timeout=10000)
    check("Apify rejected the key" in kp.locator("#setup-error").inner_text(), f"wrong Apify token stops setup ({kp.locator('#setup-error').inner_text()})")
    check(kp.locator("#setup-keycheck li[data-state=bad]").count() == 1 and "rejected this token" in kp.locator("#setup-keycheck").inner_text(), "key check lists the rejected token")
    check(kp.locator("#view-setup").is_visible() and sum(1 for m, u, a in calls["apify"] if "/runs" in u) == runs_before, "nothing saved and no search run with a bad key")
    check(idb(kp) == {} or "plain" not in idb(kp), "bad key not saved")
    kp.fill("#setup-apify", TOKEN)
    check(kp.locator("#setup-keycheck").is_hidden(), "editing the key hides the old result")
    kp.click("label:has(input[name=setup-li-provider][value=apollo])")
    kp.click("label:has(input[name=setup-provider][value=apify])")
    kp.fill("#setup-apollo", APOLLO_KEY)
    kp.click("#setup-check")
    expect(kp.locator("#setup-keycheck li[data-state=ok]")).to_have_count(2, timeout=10000)
    txt = kp.locator("#setup-keycheck").inner_text()
    check("Apify token works" in txt and "Apollo.io key works" in txt, f"Check keys shows both keys working ({txt!r})")
    health = [u for m, u, k in calls.get("apollo", []) if u.endswith("/auth/health")]
    check(len(health) >= 1 and not any("mixed_companies" in u for m, u, k in calls.get("apollo", [])[-len(health):]), "Apollo check uses only the free health endpoint")
    n_me = sum(1 for m, u, a in calls["apify"] if u.endswith("/users/me"))
    kp.click("#setup-save")
    expect(kp.locator("#view-app")).to_be_visible(timeout=10000)
    check(sum(1 for m, u, a in calls["apify"] if u.endswith("/users/me")) == n_me, "keys that just passed aren't checked again on save")
    # Keys dialog has its own check
    kp.click("#btn-keys")
    kp.fill("#k-apollo", "wrong")
    kp.click("#k-check")
    expect(kp.locator("#k-keycheck li[data-state=bad]")).to_have_count(1, timeout=10000)
    check("Apollo.io rejected this key" in kp.locator("#k-keycheck").inner_text(), "Keys dialog check flags a wrong Apollo key")
    kp.screenshot(path=str(OUT / "23-key-check.png"))
    kctx.close()

    # A source whose results can't be read gets a clear warning
    flags["li_changed"] = True
    wctx = b.new_context(viewport={"width": 1280, "height": 900})
    wctx.route("https://api.apify.com/**", apify)
    wp = wctx.new_page()
    wp.goto(URL)
    wp.fill("#setup-apify", TOKEN); wp.fill("#setup-keywords", "Designer")
    wp.click("#setup-go")
    expect(wp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    expect(wp.locator("#notice")).to_be_visible()
    nt = wp.locator("#notice").inner_text()
    check("Some results couldn’t be read" in nt and "LinkedIn via Apify sent back 6 results, but Sextant couldn't read any of them" in nt, f"unreadable LinkedIn results flagged ({nt!r})")
    check(wp.locator("#notice a").get_attribute("href") == "https://github.com/jimliddle/sextant-job-search/issues", "warning links to GitHub issues")
    wp.reload()
    expect(wp.locator("#notice")).to_be_visible(timeout=10000)
    check("couldn't read any" in wp.locator("#notice").inner_text(), "warning still shown after reload")
    wp.screenshot(path=str(OUT / "24-unreadable-warning.png"))
    wctx.close()
    flags["li_changed"] = False

    # Applied / rejected: drag, swipe, keys and the menu; company flags; corrections
    flags["marks"] = True
    xctx = b.new_context(viewport={"width": 1280, "height": 1000}, accept_downloads=True)
    xctx.route("https://api.apify.com/**", apify)
    xp = xctx.new_page()
    popups = []
    xctx.on("page", lambda pg_: popups.append(pg_))
    xp.goto(URL)
    xp.fill("#setup-apify", TOKEN); xp.fill("#setup-keywords", "Engineer")
    xp.click("#setup-go")
    expect(xp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    card = lambda t: xp.locator("#jobs .job-item", has=xp.locator(".title", has_text=t)).first
    check(xp.locator("#swipe-hint").is_visible() and "Drag a job right" in xp.locator("#swipe-hint").inner_text(), "hint explains dragging on a computer")

    def drag(t, dx):
        card(t).scroll_into_view_if_needed()
        box = card(t).bounding_box()
        y = box["y"] + 24
        x = box["x"] + box["width"] / 2
        xp.mouse.move(x, y); xp.mouse.down()
        for i in range(1, 11): xp.mouse.move(x + dx * i / 10, y + 2)
        xp.mouse.up()
        xp.wait_for_timeout(250)

    monzo = "Senior Software Engineer, Payments"
    drag(monzo, 220)
    check("Applied" in card(monzo).locator(".badge-mark").inner_text(), "dragging right marks a job applied")
    check(not popups, "dragging doesn't open the job link")
    check("Application in progress here: Senior Software Engineer, Payments, applied" in card("Engineering Manager").inner_text(), "other job at the same company says an application is in progress")
    check(not xp.locator("#swipe-hint").is_visible(), "hint goes once a job is marked")
    drag(monzo, 40)
    check(card(monzo).locator(".badge-mark.rejected").count() == 0, "a short drag does nothing")
    drag(monzo, 220)
    check(card(monzo).locator(".badge-mark.rejected").count() == 1 and "Rejected, applied" in card(monzo).inner_text(), "dragging right again marks it rejected")
    check("Rejected here before: Senior Software Engineer, Payments" in card("Engineering Manager").inner_text(), "other job at the company says you were rejected")
    drag(monzo, -220)
    check(card(monzo).locator(".badge-mark:not(.rejected)").count() == 1, "dragging left goes back to applied")
    drag(monzo, 220)  # rejected again for the rest of the test

    # keyboard on an agency job
    card("Sales Executive").locator(".title").focus()
    xp.keyboard.press("ArrowRight")
    check("Applied" in card("Sales Executive").inner_text() and "Posted by a recruitment agency" in card("Sales Executive").inner_text(), "arrow key marks applied; agency job says it isn't linked")
    check("Application in progress" not in card("Account Manager").inner_text(), "agency jobs don't flag each other")
    check(xp.evaluate("document.activeElement.classList.contains('title')"), "focus stays on the job after a key press")

    # the menu, on a job with no named employer
    card("Founding Engineer").locator(".job-more").click()
    expect(xp.locator("#dlg-job")).to_be_visible()
    check("doesn’t look like a company name" in xp.locator("#dlg-job-employer").inner_text(), "menu explains an unnamed employer isn't linked")
    xp.click("#dlg-job-actions >> text=Mark as applied")
    check("doesn’t name the employer" in card("Founding Engineer").inner_text(), "unnamed employer job is marked but not linked")

    # corrections: Monzo is an agency after all, then let Sextant decide
    card("Engineering Manager").locator(".job-more").click()
    check("Sextant treats “Monzo” as the employer" in xp.locator("#dlg-job-employer").inner_text(), "menu says which company is the employer")
    xp.click("#dlg-job-employer >> text=It’s a recruitment agency")
    check("You’ve said “Monzo” is a recruitment agency" in xp.locator("#dlg-job-employer").inner_text(), "correction is shown in the menu")
    check("Rejected here before" not in card("Engineering Manager").inner_text(), "after marking Monzo an agency, its jobs aren't linked")
    xp.click("#dlg-job-employer >> text=Let Sextant decide")
    xp.click("#dlg-job [data-close]")
    check("Rejected here before" in card("Engineering Manager").inner_text(), "letting Sextant decide links them again")
    card("Account Manager").locator(".job-more").click()
    xp.click("#dlg-job-employer >> text=It’s the real employer")
    xp.click("#dlg-job [data-close]")
    check("Application in progress here: Sales Executive" in card("Account Manager").inner_text(), "saying Hays is the employer links its jobs")

    # My applications, CSV, reload
    xp.check("#applied-only")
    titles = sorted(xp.locator("#jobs .title").all_inner_texts())
    check(titles == sorted([monzo, "Sales Executive", "Founding Engineer"]), f"My applications shows only marked jobs ({titles})")
    with xp.expect_download() as dl:
        xp.click("#btn-csv")
    import csv as _csv
    rows = list(_csv.reader(io.StringIO(pathlib.Path(dl.value.path()).read_text(encoding="utf-8-sig"))))
    hdr = rows[0]
    mz = next(r for r in rows if r[0] == monzo)
    check(mz[hdr.index("Status")] == "Rejected" and mz[hdr.index("Applied date")] and mz[hdr.index("Rejected date")], f"CSV has status and dates ({dict(zip(hdr, mz))})")
    xp.uncheck("#applied-only")
    xp.screenshot(path=str(OUT / "25-marks.png"), full_page=True)
    xp.reload()
    expect(xp.locator("#jobs .job").first).to_be_visible(timeout=10000)
    check(card(monzo).locator(".badge-mark.rejected").count() == 1 and "Rejected here before" in card("Engineering Manager").inner_text(), "marks and flags survive a reload")

    # Clear results keeps applications; the next search keeps their marks
    xp.click("#btn-clear-results")
    xp.click("#confirm-ok")
    xp.wait_for_timeout(300)
    left = sorted(xp.locator("#jobs .title").all_inner_texts())
    check(left == sorted([monzo, "Sales Executive", "Founding Engineer"]), f"Clear results keeps jobs marked applied or rejected ({left})")
    xp.click("#btn-keys"); xp.fill("#k-apify", TOKEN); xp.click("#k-save")  # this mode forgets keys on reload
    xp.click("#run")
    expect(xp.locator("#jobs .job-item", has=xp.locator(".title", has_text="Engineering Manager"))).to_be_visible(timeout=15000)
    check("Rejected here before" in card("Engineering Manager").inner_text() and card(monzo).locator(".badge-mark.rejected").count() == 1, "marks carry through the next search")
    xctx.close()

    # Touch: a real swipe marks a job; a vertical scroll doesn't
    tctx = b.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    tctx.route("https://api.apify.com/**", apify)
    tp = tctx.new_page()
    tp.goto(URL)
    tp.fill("#setup-apify", TOKEN); tp.fill("#setup-keywords", "Engineer")
    tp.click("#setup-go")
    expect(tp.locator("#jobs .job").first).to_be_visible(timeout=15000)
    check("Swipe a job right" in tp.locator("#swipe-hint").inner_text(), "hint says swipe on a phone")
    cdp = tctx.new_cdp_session(tp)
    def swipe(t, dx, dy=0):
        it = tp.locator("#jobs .job-item", has=tp.locator(".title", has_text=t)).first
        it.scroll_into_view_if_needed()
        bx = it.bounding_box()
        x0, y0 = bx["x"] + 60, bx["y"] + 30
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x0, "y": y0}]})
        for i in range(1, 11):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x0 + dx * i / 10, "y": y0 + dy * i / 10}]})
            tp.wait_for_timeout(16)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        tp.wait_for_timeout(300)
        return it
    it = swipe("Staff Engineer", 0, -200)
    check(it.locator(".badge-mark").count() == 0, "scrolling up and down doesn't mark a job")
    it = swipe("Staff Engineer", 240)
    check(it.locator(".badge-mark").count() == 1 and len(tctx.pages) == 1, "swiping right on a phone marks the job applied without opening it")
    tp.screenshot(path=str(OUT / "26-marks-phone.png"))
    tctx.close()

    # "Nothing" mode warns that marks are forgotten
    nctx = b.new_context(viewport={"width": 1280, "height": 900})
    nctx.route("https://api.apify.com/**", apify)
    np_ = nctx.new_page()
    np_.goto(URL)
    np_.click("label:has(input[name=setup-mode][value=none])")
    np_.fill("#setup-apify", TOKEN); np_.fill("#setup-keywords", "Engineer")
    np_.click("#setup-go")
    expect(np_.locator("#jobs .job").first).to_be_visible(timeout=15000)
    np_.locator("#jobs .job-more").first.click()
    np_.click("#dlg-job-actions >> text=Mark as applied")
    check("forgotten when you close the tab" in np_.locator("#toasts").inner_text(), "Nothing mode warns that marks are forgotten")
    nctx.close()
    flags["marks"] = False

    # Framed: the app must stay hidden
    f = b.new_context()
    fp = f.new_page()
    fp.route("http://evil.test/", lambda r: r.fulfill(content_type="text/html", body='<iframe id="x" src="http://localhost:8080/" sandbox="allow-scripts allow-same-origin" width="800" height="600"></iframe>'))
    fp.goto("http://evil.test/")
    fp.wait_for_timeout(1500)
    frame = fp.frame_locator("#x")
    check(not frame.locator("#view-setup").is_visible(), "app hidden when framed by another site")
    f.close()

    real_errors = [e for e in errors if "favicon" not in e and "inside a frame" not in e]
    check(not real_errors, f"no console errors / CSP or Trusted Types violations {real_errors[:5]}")
    b.close()

print(f"\n{check.failed} failed")
sys.exit(1 if check.failed else 0)
