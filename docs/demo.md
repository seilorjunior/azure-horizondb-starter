# Three-minute demo

[README](../README.md) | [Workshop](workshop.md)

![Synthetic notebook UI](images/field-notes.png)

[Play the recorded fixture walkthrough](images/walkthrough.webm).
The media uses only browser-test identity/API fixtures and synthetic content.
It demonstrates the actual UI, not real Entra login, persistence or Azure health.

## Live presenter script

| Time | Show | Explain |
| --- | --- | --- |
| 0:00-0:30 | Architecture in the README | Browser gets an Entra token; only API reaches PostgreSQL |
| 0:30-1:15 | Sign in, create a synthetic note | No browser-supplied owner or database secret |
| 1:15-1:45 | Resolve, reopen, refresh | Persistence and state changes; no automatic write retries |
| 1:45-2:30 | Separate account B browser profile | A's data is absent; explain server-side filtering |
| 2:30-3:00 | Request ID and cleanup plan | Trace failures safely; scaling to zero does not stop DB billing |

Use the [facilitator preflight](facilitator.md) before a live session. Never show
token contents, portal secret panels or real participant notes in recordings.

## Recreate the safe media

Install the [browser tooling](local-development.md#browser-and-production-image-checks).
Leave `BROWSER_BASE_URL` unset; capture refuses an external server.
Set `LAB_DOCS_CAPTURE=true` only for this single command:

```powershell
$env:LAB_DOCS_CAPTURE = 'true'
try { python tests/browser/test_ui.py BrowserTests.test_create_resolve_reopen_delete_and_sign_out }
finally { Remove-Item Env:\LAB_DOCS_CAPTURE }
```

```bash
LAB_DOCS_CAPTURE=true python tests/browser/test_ui.py BrowserTests.test_create_resolve_reopen_delete_and_sign_out
```

The test owns/stops Vite and writes only the screenshot and WebM linked above.
Do not enable capture for the entire suite: each test would replace the video.
Review the resulting media before committing; fonts/rendering may differ by OS.
