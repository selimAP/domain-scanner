# Domain scanner

A small local website that finds unregistered domains. Describe what you want, or use the filters:

- `4 letters, starts with a, .com`
- `ten domains with 5 letters, pronounceable, .com`
- `find all 5 letter words .org`

It supports 23 endings, real English and German words, and has no dependencies.

## Run it

Needs Node 20 or newer. There is nothing to install.

    npm start        # http://localhost:4173, this computer only
    npm run share    # also reachable from phones and laptops on the same Wi-Fi
    npm test

Set `PORT` to use another port. `npm run share` has no password, so use it only on a network you trust.
It is not meant to be put on the public internet: anyone could use up your registry quotas.

## How it works

1. The sentence is turned into filters by fixed rules (no AI), and the filters into candidate names.
2. The registry's own DNS servers are asked about each name. Most taken names are settled here.
3. The rest is confirmed with the registry over RDAP and WHOIS. Where both are used, both must agree
   before a name is called free. Reserved and unclear names are counted separately.

"Free" means unregistered. Some registries don't reveal that a name is premium or held back, so check the
price at a registrar.

## Please be considerate

Registries limit how often they can be asked, some with a daily quota. The scanner paces itself, waits when
told to, and stops asking when a quota is used up. Please keep the limits in `checker.js` and `dns.js`, and
follow each registry's terms of use.

## Code

- `public/names.js`: understands the sentence and generates names. Shared with the server.
- `dns.js`: small UDP DNS client that keeps many lookups in flight and adapts its speed.
- `server.js`: the website, and the scan pipeline (quick DNS pass feeding registry checks).
- `checker.js`: the registry's DNS servers first, then RDAP and WHOIS. Where a registry offers both,
  both must agree before a name is free. Reserved and unclear names are counted separately.
- `words.js`: real-word searches, from `data/words-en.txt` and `data/words-de.txt` (most common first).
  German umlauts are written ae, oe, ue, ss.
- To add an ending, add it to `TLDS` in `names.js` and `REGISTRIES` in `checker.js`.

The page loads its font from Google Fonts, and "Check price" opens Namecheap. Nothing else is sent to third
parties apart from the domain lookups.

## Word lists

The lists in `data/` have their own sources and licence (CC BY-SA 4.0), see [data/README.md](data/README.md).
