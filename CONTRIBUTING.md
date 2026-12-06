# Contributing to Velum Code

## Licensing

The application and plugin SDK are licensed under the Apache License 2.0
(see [LICENSE](LICENSE)). Contributions intentionally submitted for inclusion
are accepted under the same terms, as Section 5 of the license describes; this
document introduces no separate contributor license agreement or copyright
assignment.

Before submitting, confirm you have authority to license the work and preserve
any third-party notices. Ideas and ordinary bug reports can still be discussed
in the issue tracker; keep them free of confidential material.

## Workflow

1. Read the [development guide](docs/development.md) and use the pinned tools.
2. Make a focused branch from the intended base. Preserve `.git` and repository
   structure; keep installers, caches, credentials and personal data out of source.
3. Describe the problem and the change. Update the user guide when behavior
   changes, and the privacy notice when storage/network behavior changes.
4. Use the existing checks relevant to the change as described in the development
   guide. Include results and limitations in the review description.
5. For dependency changes, regenerate notices and covered-source artifacts using
   the [legal release guide](docs/legal-release.md). Do not remove upstream rights
   or replace an upstream license with the project's license.

Security problems require the [private reporting process](SECURITY.md).
Non-sensitive bugs and proposals can use the
[issue tracker](https://github.com/velumix/VelumCode/issues).
