# Security policy

## Reporting a vulnerability

Please report security problems **privately**, through GitHub's private vulnerability reporting:

**[Report a vulnerability](https://github.com/Laki4Ever79/bringup/security/advisories/new)**

Only the maintainers see the report. Please don't open a public issue, discussion or pull request with the details. If
the form isn't available, open a public issue that says only "please open a private channel", without details.

## What happens next

| When | What |
|---|---|
| Within 7 days | A first answer from a person. |
| Within 14 days | We aim to give our assessment: whether it's a vulnerability, and how severe. |
| Within 90 days | We aim to have a fix or a mitigation, and a published GitHub security advisory (with a CVE where it applies). |

We agree the disclosure date with you: earlier if the fix ships sooner, faster if the problem is being exploited. We
credit you in the advisory if you want to be named. There is no paid bounty: we can offer credit, not money.

## Supported versions

| What | Gets security fixes |
|---|---|
| `bringup-mcp` on npm, the newest minor version | Yes |
| Older `bringup-mcp` versions | No: please upgrade |
| Oposum Studio (the hosted page) | Always runs the latest version |

## Scope

In scope:

- The `bringup-mcp` package and this repository's code.
- The hosted Studio.
- What the generator writes (firmware, board and case files): if it produced an insecure default, such as a hard-coded
  secret or an open port, that's ours to fix.

Your own design and the device you build and ship are yours: we fix the generator, but we can't support or answer for
products other people make with it.

Please don't:

- Test against other people's accounts or data.
- Run denial-of-service or high-volume tests against the live server.
- Make real purchases or payment tests beyond your own subscription: the live site takes real payments.
- Test the third-party services we use (hosting, payments, GitHub): report problems in them to them.
- Use social engineering or physical attacks.

## Good-faith research

Research that follows this policy is welcome, and we won't take legal action against it. Good faith means:

- You use only your own account and your own data.
- If you reach someone else's data, you stop, don't copy or keep it, and tell us.
- You give us the agreed time before publishing anything.
- You stay within the law.

We can only speak for ourselves: not for the third parties we run on (hosting, payments, GitHub).
