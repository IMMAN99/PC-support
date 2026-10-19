# Security and privacy notes

This repository contains a static, browser-side application. HTML and JavaScript delivered to a browser are public to that browser's user; they cannot keep embedded credentials confidential.

## Important limitations

- A newly entered Google Gemini API key is held only in page memory. It is not written to `localStorage`, `sessionStorage`, IndexedDB, or another persistent store, and is cleared when the page reloads. The page sends it in the `x-goog-api-key` header rather than the URL; this reduces URL leakage but does not make a browser-held key secret. Same-origin scripts, browser extensions, and a compromised page may access it. Never commit a real key or use a privileged production key in this front end.
- For a legacy key from an earlier version, the page checks only whether the storage key name exists. It never reads or uses the saved value. The user is asked before it is removed; declining leaves it stored but ignored. Deletion occurs only after the explicit removal choice.
- When the optional Gemini integration is used, diagnostic text or image content is sent from the browser to Google's Generative Language API. Do not submit sensitive personal, customer, or confidential data unless the data owner and applicable privacy requirements permit it.
- Booking, remote-support, and credit-related state is client-side `localStorage`; it is not shared across devices and is not authoritative for payments, identity, or service operations. The current workspace has no application backend.

## Reporting a vulnerability

Do not post credentials, personal data, or an exploitable vulnerability in a public issue. After the repository is created, the owner should enable GitHub private vulnerability reporting or provide another private contact route. If a credential is ever exposed, revoke/rotate it immediately; deleting the current file does not remove it from Git history.
