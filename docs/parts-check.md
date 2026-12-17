# Oposum-parts-check

`Oposum-parts-check/1.0` is the price check in [Oposum](https://github.com/Laki4Ever79/bringup) (formerly Bringup), an
open-source tool that designs hardware. It also reads a part maker's datasheet when a design needs a part's facts. A design lists the parts to buy, each with a link to a shop's product page. When the person
working on the design asks for today's prices, this check opens those product pages and reads the price, stock and
lead time the page publishes for search engines (its schema.org `Offer`).

## What it reads, and how often

- It reads only the product pages a design names: one page per part, never a whole site and never a search or a cart.
- It reads your `robots.txt` first, at most once a day, and obeys it.
- If your `robots.txt` answer isn't a robots file (a web page, a bot check, a 403 or a server error), the check makes no
  automated reads of your shop at all.
- It waits at least 3 seconds between two reads of one shop, or your `Crawl-delay` if that is longer.
- It keeps what it read for a day, so repeated runs don't read the same page again.
- Each price is shown with the date it was read and a link to your page. Bringup never fills in a price or a stock
  level your page didn't state.

## How to opt out

Add this to your `robots.txt`:

```
User-agent: Oposum-parts-check
Disallow: /
```

Rules written for its old name, `Bringup-parts-check`, are still obeyed.

The check obeys it on its next daily read of your `robots.txt`. You can also allow some pages and disallow others; the
check follows the usual rules (the longest matching path wins, `*` and `$` work).

Shops whose terms forbid automated use are never read, linked or priced by Bringup, whatever their `robots.txt` says.
To be added to that list, or for anything else about this check, open an issue on the
[Bringup repository](https://github.com/Laki4Ever79/bringup/issues).
