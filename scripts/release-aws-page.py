"""Download page for the Ulejra desktop app, built from releases.json by scripts/release-aws.sh."""
import html
import json
import sys

data = json.load(open(sys.argv[1]))
latest = data["latest"]
esc = html.escape


def size(n):
    return f"{n / 1_000_000:,.1f} MB"


def date(iso):
    return f'<time datetime="{esc(iso)}">{esc(iso[:10])}</time>'


def card(kind, title, button, platform_note, install_note):
    f = latest.get(kind)
    if not f:
        return (f'<section class="card"><h2>{title}</h2>'
                f'<p class="muted">No build published yet.</p></section>')
    href = f.get("alias") or f["url"]
    extra = ""
    if kind == "win-setup" and "win-portable" in latest:
        p = latest["win-portable"]
        extra = (f'<p><a href="{esc(p.get("alias") or p["url"])}">Portable version</a> '
                 f'<span class="muted">(no install, {size(p["size"])})</span></p>')
    return f"""<section class="card">
  <h2>{title}</h2>
  <p class="muted">{platform_note}</p>
  <p><a class="button" href="{esc(href)}">{button}</a></p>
  <p class="meta">Version {esc(f["version"])} · {size(f["size"])} · {date(f["published"])}</p>
  {extra}
  <details><summary>Installing</summary>{install_note(f)}</details>
  <p class="meta sha">SHA-256 <code>{esc(f["sha256"])}</code></p>
</section>"""


def mac_note(f):
    if f.get("signed") == "yes":
        return "<p>Open the .dmg and drag Ulejra to Applications.</p>"
    return ("<p>Open the .dmg and drag Ulejra to Applications. The first time you open it, macOS says it "
            "cannot check Ulejra for malicious software, because this build is not notarized by Apple yet. "
            "Open <b>System Settings → Privacy &amp; Security</b>, scroll down and click <b>Open Anyway</b>. "
            "You only do this once.</p>")


def win_note(f):
    if f.get("signed") == "yes":
        return ("<p>Run the installer. Windows may still show a SmartScreen notice while the new signature "
                "builds reputation: click <b>More info</b>, check that the publisher is Ulejra, then "
                "<b>Run anyway</b>.</p>")
    return ("<p>Run the installer. This build is not code-signed yet, so Windows SmartScreen shows "
            "“Unknown publisher”: click <b>More info</b>, then <b>Run anyway</b>.</p>")


rows = []
for v in data["versions"]:
    links = " · ".join(
        f'<a href="{esc(f["url"])}">{esc(f["name"].split(v["version"] + "-", 1)[-1])}</a>'
        f' <span class="muted">{size(f["size"])}</span>'
        for _, f in sorted(v["files"].items()))
    first = min(f["published"] for f in v["files"].values())
    rows.append(f'<tr><th scope="row">{esc(v["version"])}</th><td>{date(first)}</td><td>{links} · '
                f'<a href="/releases/{esc(v["version"])}/SHA256SUMS">SHA256SUMS</a></td></tr>')

print(f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Download Ulejra for macOS and Windows</title>
<meta name="description" content="Download the Ulejra desktop app for macOS (Apple Silicon) and Windows.">
<meta name="color-scheme" content="light dark">
<style>
:root {{ --fg:#101418; --muted:#5b6470; --bg:#f6f7f9; --card:#fff; --line:rgba(16,20,24,.12); --accent:#0b5cd5; }}
@media (prefers-color-scheme: dark) {{
  :root {{ --fg:#eef1f4; --muted:#a3acb7; --bg:#0e1116; --card:#161b22; --line:rgba(238,241,244,.14); --accent:#6ea8ff; }}
}}
* {{ box-sizing:border-box; }}
body {{ margin:0; font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--fg); background:var(--bg);
  padding:max(1.5rem,env(safe-area-inset-top)) max(1rem,env(safe-area-inset-right)) 3rem max(1rem,env(safe-area-inset-left)); }}
main {{ max-width:60rem; margin:0 auto; }}
.skip {{ position:absolute; left:-999px; }} .skip:focus {{ left:1rem; top:1rem; background:var(--card); padding:.5rem; }}
h1 {{ font-size:1.75rem; margin:0 0 .25rem; }}
.cards {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(17rem,1fr)); gap:1rem; margin:1.5rem 0 2.5rem; }}
.card {{ background:var(--card); border:1px solid var(--line); border-radius:12px; padding:1.25rem;
  box-shadow:0 1px 2px rgba(0,0,0,.04),0 4px 12px rgba(0,0,0,.04); }}
.card h2 {{ margin:0; font-size:1.2rem; }}
.muted, .meta {{ color:var(--muted); }} .meta {{ font-size:.875rem; margin:.25rem 0; font-variant-numeric:tabular-nums; }}
.sha code {{ font-size:.75rem; word-break:break-all; }}
a {{ color:var(--accent); }} a:focus-visible, summary:focus-visible {{ outline:2px solid var(--accent); outline-offset:2px; border-radius:4px; }}
.button {{ display:inline-block; min-height:44px; padding:.6rem 1.1rem; border-radius:8px; background:var(--accent); color:#fff;
  font-weight:600; text-decoration:none; touch-action:manipulation; }}
.button:hover {{ filter:brightness(1.1); }}
details {{ margin:.5rem 0; }} summary {{ cursor:pointer; min-height:24px; }}
table {{ width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; font-size:.9rem; }}
th, td {{ text-align:left; padding:.5rem .5rem .5rem 0; border-top:1px solid var(--line); vertical-align:top; }}
.table {{ overflow-x:auto; }}
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<main id="main">
<h1>Download Ulejra</h1>
<p class="muted">The Ulejra desktop app for macOS and Windows.</p>
<div class="cards">
{card("mac-dmg", "Ulejra for macOS", "Download for Mac", "Apple Silicon (M1 or newer). Intel Macs are not supported.", mac_note)}
{card("win-setup", "Ulejra for Windows", "Download for Windows", "Windows 10 or 11, 64-bit (x64).", win_note)}
</div>
<h2>All versions</h2>
<div class="table"><table>
<thead><tr><th scope="col">Version</th><th scope="col">Published</th><th scope="col">Files</th></tr></thead>
<tbody>
{"".join(rows) or '<tr><td colspan="3" class="muted">Nothing published yet.</td></tr>'}
</tbody></table></div>
<p class="meta">Check a download on macOS with <code>shasum -a 256 &lt;file&gt;</code>, on Windows with
<code>Get-FileHash &lt;file&gt;</code>, and compare with the SHA-256 above.</p>
</main>
<script>
for (const t of document.querySelectorAll('time')) {{
  const d = new Date(t.dateTime);
  if (!isNaN(d)) t.textContent = d.toLocaleDateString(undefined, {{ year: 'numeric', month: 'short', day: 'numeric' }});
}}
</script>
</body>
</html>""")
