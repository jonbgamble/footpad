## Footpad Overview

Footpad is a browser-based, open source, fantasy tactics game with character progression inspired by tactical strategy titles like XCOM, Invisible Inc, and Cyber Knights Flashpoint. You control one or more merry misfits taking jobs from NPC contacts in a world where the "law" is enforced by corrupt feudal lords. Gameplay is split between a home base (strategic layer) and small-map tactical jobs.

See [docs/](docs/) for design notes, architecture, and lore.

If you stumbled here looking for something playable, we're not there yet. Footpad is currently crawling out of proof of concept into the engine creation and refinement stage. I wouldn't say no to quality, bespoke art and 3d models, none of which I have yet.. but I'm not expecting contributors anytime soon.

Here is the state of things (dev sandbox, not game UI):

![Dev sandbox](./docs/footpad-sandbox.jpg)

i.e. This public Github repo is mostly a free backup service for me. But do check back in nine months!

## Guiding principles

- Babylon.js for clientside rendering and animation, no other frameworks yet
- Use webaudio for now. I think convolver node and 3d panner can get us there
- No npmjs dependencies without solid justification
- Spaghetti isn't wanted. Always be cognizant of what has already been implemented. Abstract and adapt. Using AI is fine, slop is not. And slop layered on slop will wreck things for human contributions.
- Speaking of AI, I hope to lean on it for the 3d asset pipeline until artists can be found. I'm acquainted with the technical concepts in code, but modeling is not one of my few core skills.
- For any external contributors, I don't need a disclaimer for AI unless it's relevant to licensing (assets). But a contributor should understand every line of code they wish to merge. Contributions outside of your wheelhouse are probably counter-productive.

## Logistics and Planning

The plan is to support free offline play and self-hosting, with those progressions separate from any "official" accounts.

- **Code license:** [GNU AGPLv3](LICENSE) — covers all source code, build/pipeline scripts, HTML/CSS, and documentation.
- **Asset license:** See [ASSETS_LICENSE.md](ASSETS_LICENSE.md) — original Footpad assets are CC BY-SA 4.0, with explicit carve-outs for third-party assets and service outputs (such as Mixamo rigs/animations).

I would love to explore licensing actual recorded music from various folk artists for the tavern. If there's a universe where good songs could be licensed in return for attribution and a link to the spotify/youtube music page, that would be amazing. Which means it's probably not realistic. :(

Long term goal - fund official hosting through a subscription model after a free trial. If a public hosted multiplayer ever happens, people that use it must support it financially. Something like, make an official account, get some amount of free multiplayer play, then your account goes on ice (no multiplayer) and further progression on those footpads would be $4-6 a month.
