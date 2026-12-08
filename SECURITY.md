# Security policy

This is an educational sample, not a supported production service. Fixes target
the latest default-branch code; older releases have no maintenance commitment.

## Report privately

Do not open a public issue for an exploitable vulnerability or include real
credentials, access tokens, personal data or customer resources in a report.
On the published GitHub repository, use **Security > Advisories > Report a
vulnerability** after private vulnerability reporting has been enabled.

If that button is unavailable, use GitHub Support to arrange a private reporting
route; do not disclose the vulnerability through a public bug template.
The release checklist requires maintainers to enable private reporting.

Provide the affected commit, a minimal synthetic reproduction, impact and
suggested mitigation if known. Do not test against another person's deployment.
Response times are best effort; there is no SLA or bounty program.

If a credential was exposed, revoke/rotate it immediately. Deleting a file or
rewriting Git history does not invalidate a credential or remove existing copies.
Secret scanners and passing CI reduce risk but do not certify the lab secure.
