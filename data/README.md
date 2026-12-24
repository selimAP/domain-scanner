# Word lists

`words-en.txt` and `words-de.txt` hold lowercase words, most common first. They are derived data:
words that appear in a dictionary, ranked by how often they occur in film subtitles.

| Source | Used for | Licence |
|---|---|---|
| [FrequencyWords](https://github.com/hermitdave/FrequencyWords) by Hermit Dave (OpenSubtitles 2018) | ranking, both languages | CC BY-SA 4.0 (content) |
| [german-wordlist](https://github.com/enz/german-wordlist) | German dictionary | CC0 1.0 |
| ENABLE, via [dolph/dictionary](https://github.com/dolph/dictionary) | English dictionary | commonly distributed as public domain; that repository states no licence |

Changes made: kept only words found in both sources, dropped rare ones, lowercased, and wrote German
umlauts as ae, oe, ue and ss.

Because the ranking comes from FrequencyWords, both files are shared under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), whatever licence the code has.
