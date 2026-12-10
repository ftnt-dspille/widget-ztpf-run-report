# Contributing

1. Branch from the default branch, make the change, and run the tests: `npx jest`.
2. Open a pull request and merge it once CI is green. Don't edit the version: the release sets it.
3. To release, tag the commit you want to ship with a version newer than the one on soarshelf, and push
   the tag. The message becomes the changelog entry.

   ```
   git tag -a v1.0.8 -m "What changed, in a line or two"
   git push origin v1.0.8
   ```

   The `release` workflow sets that version in `widget/info.json` and the controller names, runs the
   tests, commits the version, publishes a GitHub release with the package, and uploads it to soarshelf.
   An update from the item's author or a listed maintainer at trusted tier publishes without review when
   the checks find nothing; anything they flag goes to a maintainer.

If the workflow fails on "tag a newer version", soarshelf already has that version: tag the next one.
