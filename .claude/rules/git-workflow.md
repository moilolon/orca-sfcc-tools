# Git workflow

Repository: `moilolon/orca-sfcc-tools`. Default branch: `main`.

## Branches

Format `<type>/<short-description>`, lowercase kebab-case, always off `main`.

Types: `feature`, `bugfix`, `hotfix`, `refactor`, `docs`, `style`, `test`, `chore`.

## Commits

Conventional format, imperative, lowercase, in English:

```text
type(scope): description

[optional body: the why, when not obvious]
```

- The scope is optional; the types are the ones above.
- One line of at most 72 characters with no trailing period, for example
  `feature(settings): add the settings page`.
- A body only when the why is not obvious: a blank line, then lines wrapped at 72.
- No `Co-Authored-By` or other attribution.

## Pull requests

- Title `type: Description`, squash-merged into `main` (GitHub appends `(#N)`), with the PR title
  and body as the commit.
- Body: *What changes*, *Why* and *How to check it*.
- Assignee: `moilolon`. The labeler workflow assigns a pull request that has none when it is
  opened; Dependabot's come assigned from `dependabot.yml`.
- Checks (`.github/workflows/checks.yml`, job `checks`) must be green before merging.
