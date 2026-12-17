# Your own shop keys

Oposum prices parts from LCSC and JLCPCB on its own. If you also buy from DigiKey, Mouser or Octopart's sellers, you
can add **your own key** for that shop. Then, when you open a part on your machine, you see that shop's live price and
stock beside the design's own sourcing.

## What a key is

A shop key is the password-like pair (or single value) a distributor gives you for its official API. You get it from
the shop itself, under your own account, and you agree to its terms there. It is yours: Oposum doesn't have one and
doesn't share one.

| Shop | What you copy | Where you get it |
|---|---|---|
| DigiKey | Client ID and Client Secret | [developer.digikey.com](https://developer.digikey.com/): an organisation and a Production app with Product Information |
| Mouser | Search API key | [mouser.com/api-hub](https://www.mouser.com/api-hub/): request a Search API key in My Mouser (it comes by email) |
| Nexar (Octopart) | Client ID and Client Secret | [portal.nexar.com](https://portal.nexar.com/): an app with the Supply scope (the free plan has a small monthly part quota) |

## Where it stays

- The key is saved on your computer only, in `~/.bringup/.env`, a file only you can read. It is asked for at a hidden
  prompt and never taken from the command line, so it doesn't end up in your shell history.
- It is never sent to Studio, never put in a design, and never given to the AI model.
- What the shop answers stays on your machine too. It shows in the local view of a design (the one your machine
  serves), named as that shop's, with the time it answered. It is not saved in the design, the parts catalog or the
  run's files, and Studio's pages never show it.
- DigiKey's and Mouser's answers are not kept at all: each look-up is live. Nexar's terms allow keeping an answer for up
  to 24 hours, so Oposum keeps each part's latest Nexar answer in `~/.bringup/cache` for less than a day. That spares your
  monthly quota. Every Nexar line links to the part on Octopart, and gives the lowest authorised seller's price with
  the stock across sellers. Removing the Nexar key, or adding another Nexar app's key, erases those kept answers.
- When a shop doesn't answer (a spent quota, an outage), the line says "no answer from the shop", never "not listed".
- Look-ups are spaced a second apart per shop, at most four waiting and 200 a day per shop, well inside the shops'
  own limits.

## Add, check and remove a key

```bash
# which shops have a key (not the keys)
npx -y bringup-mcp shops
# add one (or mouser, nexar), checked once
npx -y bringup-mcp shops add digikey
# one check against the shop
npx -y bringup-mcp shops test digikey
# each shop's live answer for a part
npx -y bringup-mcp shops price NE555P
# forget a key (nexar: its answers too)
npx -y bringup-mcp shops remove digikey
```

If you ever paste a key into a command by mistake, Oposum refuses it and saves nothing. Revoke that key at the shop and
make a new one, since it is now in your shell history.

## Why it works this way

Each shop's API terms say what may be done with its answers: DigiKey's and Mouser's don't allow keeping them or
showing them to others, and Nexar's allow 24 hours and ask for a link to Octopart. Using your own key on your own
machine keeps that between you and the shop.
