## Node.js Support Policy for OpenFGA JS SDK

The OpenFGA JavaScript SDK follows the upstream [Node.js release policy](https://nodejs.org/en/about/previous-releases). We support Node.js versions that are currently in **LTS**, **Current** or **Maintenance** status.

### Currently Supported Versions

| Node.js Version | Upstream Support Status | Minimum Recommended Version | Tested in CI/CD Pipelines |
|:----------------|:------------------------|:---------------------------:|:-------------------------:|
| **22**          | LTS                     |           22.24.0           |            Yes            |
| **24**          | LTS                     |           24.24.0           |            Yes            |
| **26**          | Current                 |           26.15.1           |            Yes            |

### Support Details

#### Security Releases

The minimum recommended version for each release line is its latest [Node.js security release](https://nodejs.org/en/blog/vulnerability). Our CI/CD pipelines build, test and publish the SDK on these versions or newer patches of the same line, and we strongly recommend running the SDK on them as well. Earlier releases are affected by known vulnerabilities in the Node.js runtime. For example, Node.js 26 releases before 26.15.1 are affected by a [critical memory corruption vulnerability in `JSON.parse()`](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability) that can be triggered by untrusted JSON, and all releases before 22.24.0, 24.24.0 and 26.15.0 are affected by the [December 9, 2026 security releases](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases), including fixes to the bundled OpenSSL used for HTTPS connections.

#### Best-Effort Support

We will make a best effort to maintain compatibility with Node.js versions that have reached End-of-Life (EOL), but **we will not test** against them in our CI/CD pipelines. This means you may be able to use the JS SDK with older versions of Node.js (with yarn you can use the `--ignore-engines` flag), but you may not be able to run tests (because many of our testing dependencies have dropped support for EOL versions).

#### Long-term plan

This best-effort support will not continue indefinitely. We plan to modernize our JS SDK, adopt more functionality now native to the language, and add support for alternate runtimes such as Deno, Cloudflare Workers, and Vercel Edge.
