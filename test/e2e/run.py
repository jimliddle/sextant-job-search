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

def apify(route):
    req = route.request
    if req.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS)
    auth = req.headers.get("authorization", "")
    calls["apify"].append((req.method, req.url, auth))
    if auth != f"Bearer {TOKEN}":
        return route.fulfill(status=401, headers=CORS, body=json.dumps({"error": {"message": "bad token"}}))
    if "/runs" in req.url and req.method == "POST":
        ds = "ds-li" if "linkedin" in req.url else "ds-in"
        return route.fulfill(headers=CORS, body=json.dumps({"data": {"id": "run-" + ds, "status": "SUCCEEDED", "defaultDatasetId": ds}}))
    if "/datasets/ds-li/items" in req.url:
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
    check(page.locator("#run").is_disabled() and "Apify token" in page.locator("#run-hint").inner_text(), "keys gone after reload in session mode")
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
    check(hp.locator("#run").is_disabled() and "LinkedIn needs an Apify token" in hp.locator("#run-hint").inner_text(), "turning LinkedIn on asks for an Apify token")
    hctx.close()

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
