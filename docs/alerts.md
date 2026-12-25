# Email alerts

The app is a web page, so it can only check your rules while it is open. Emails come from a small daily job in this repository, `.github/workflows/alerts.yml`. It needs one setup:

1. In the app, open **Report and projects → Alerts**, add your rules, and download `rules.json`.
2. Replace `alerts/rules.json` in this repository with that file. In a public repository anyone can read its places and names; it must never contain an email address.
3. In GitHub, open **Settings → Secrets and variables → Actions** and add these repository secrets:

| Secret | Meaning |
|---|---|
| `SMTP_HOST` | Outgoing mail server of your email provider |
| `SMTP_PORT` | 587 (default) or 465 |
| `SMTP_USER` | Login name of the mail account |
| `SMTP_PASSWORD` | Its password; most providers need an "app password" here |
| `ALERT_TO` | Who gets the alerts; several addresses separated by commas |
| `ALERT_FROM` | Sender address, only if it differs from `SMTP_USER` |

4. Test it: **Actions → Climate alerts → Run workflow**.

A rule sends one email when its threshold is crossed, and another only after the value has gone back in between. If an email cannot be sent, the job fails visibly and tries again the next day. GitHub pauses scheduled jobs in public repositories after 60 days without activity; it tells you, and one click starts them again.

The data are NASA POWER daily values, a few days old. **This is not a warning service for emergencies.**
