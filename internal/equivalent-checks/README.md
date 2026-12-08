# equivalent-checks

A pinned copy of openfga/language's `pkg/js/util/equivalent-checks`, at the commit set as `EQUIVALENT_CHECKS_REF` in the [Makefile](../../Makefile). It's the part of `mergeEquivalentChecks` that reads the model and groups the checks ("Resolve"). The SDK copies it rather than depending on `@openfga/syntax-transformer`, the package it's in, which would bring antlr4, ajv and yaml into every install.

Don't edit it here. Change it in openfga/language, then:

1. Set `EQUIVALENT_CHECKS_REF` in the Makefile to the new commit's full SHA.
2. Run `make update-equivalent-checks-copy` to copy the folder at that commit.
3. Run `make check-equivalent-checks-copy`, which CI also runs, to check that the copy matches it.
4. Commit the Makefile and the copy together.

In the SDK, only [`merge-equivalent-checks/merge.ts`](../../merge-equivalent-checks/merge.ts) imports it.
