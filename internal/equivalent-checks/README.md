# equivalent-checks

A pinned copy of openfga/language's `pkg/js/equivalent-checks`, at the commit set as `EQUIVALENT_CHECKS_REF` in the [Makefile](../../Makefile). It's the part of `mergeEquivalentChecks` that reads the model and groups the checks ("Resolve"). The SDK copies it rather than depending on `@openfga/syntax-transformer`, the package it's in, which would bring antlr4, ajv and yaml into every install.

Don't edit it here. Change it in openfga/language, then run `make update-equivalent-checks-copy EQUIVALENT_CHECKS_REF=<commit>`. `make check-equivalent-checks-copy` checks that the copy matches.

In the SDK, only [`merge-equivalent-checks/merge.ts`](../../merge-equivalent-checks/merge.ts) imports it.
