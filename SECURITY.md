# Security Policy

## Supported versions

Only the latest stable release receives security fixes.

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's
private vulnerability reporting for this repository
(**Security → Report a vulnerability**) so the report stays private
until a fix is published.

Include what you found, how to reproduce it, and the impact you
believe it has. You should get an acknowledgement within a few days.

## Scope notes

- The public demo account is intentionally shared; actions taken as
  the demo user are not, by themselves, a vulnerability. Escaping the
  demo workspace into other accounts is.
- Production deployments must use distinct signing secrets of at
  least 32 characters; the API refuses to start otherwise.
