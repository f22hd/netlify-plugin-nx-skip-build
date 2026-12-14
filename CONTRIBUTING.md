# Contributions

🎉 Thanks for considering contributing to this project! 🎉

These guidelines will help you send a pull request.

If you're submitting an issue instead, please skip this document.

If your pull request is related to a typo or the documentation being unclear,
please click on the relevant page's `Edit` button (pencil icon) and directly
suggest a correction instead.

This project was made with ❤️. The simplest way to give back is by starring and
sharing it online.

Everyone is welcome regardless of personal background. We enforce a
[Code of conduct](CODE_OF_CONDUCT.md) in order to promote a positive and
inclusive environment.

# Development process

First fork and clone the repository. If you're not sure how to do this, please
watch
[these videos](https://egghead.io/courses/how-to-contribute-to-an-open-source-project-on-github).

Run:

```bash
npm install
```

Make sure everything is correctly setup with:

```bash
npm test
```

# Development tasks

The following development tasks are available. Please check the
[`package.json`](/package.json) `scripts` property for more information.

```bash
npm run build
```

Runs a Netlify Build locally with the current plugin. This can be used for
debugging and manual tests.

The local Build configuration file is [`netlify.toml`](/netlify.toml) and can be
modified.

```bash
npm run ava
```

Runs [unit tests](/test/index.js).

```bash
npm run lint
```

Lints and prettifies source files.

```bash
npm test
```

Runs both unit tests and linting.

## Releasing

Releases are automated with
[release-please](https://github.com/googleapis/release-please). Do not bump the
version or publish by hand.

1. Give every pull request a
   [Conventional Commits](https://www.conventionalcommits.org) title, since it
   becomes the squashed commit on `master`: `fix:` releases a patch, `feat:` a
   minor version (while below 1.0.0, a breaking change `feat!:` is a minor bump
   too).
2. Each merge to `master` updates an open "chore(master): release x.y.z" pull
   request with the next version and the `CHANGELOG.md` entry.
3. Merging that release pull request tags `vx.y.z`, creates the GitHub Release,
   and publishes the package to `npm` from CI (trusted publishing, with
   provenance).
