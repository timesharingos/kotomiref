[![Test and Build](https://github.com/timesharingos/kotomiref/actions/workflows/testandbuild.yml/badge.svg)](https://github.com/timesharingos/kotomiref/actions/workflows/testandbuild.yml)

# Welcome to Kotomiref
## What's this?
It is a entity-oriented, semantic, and lightweight literature management system, which helps users to discover the evolvement of a method, the aspects of a problem, and the solutions to a specific scenario.

This project originates from my urgent requirements of managing literatures when researching. The literatures relate to each other through reference, but the research objects connot be revealed by only the references. I have tried other products, such as famous Endnote, Obsidian, or online database, but none of them is suitable for me. So, this project is developed, aiming to the first-class entities, light-weight, and inferential capability. Tailoring the SGP framework, the project extends the traditional "tag-based" literature into "semantic-tag-based" literature. The primary objective of this project is to re-construct the keypoint of the literatures, so that 90% of queries can be resolved without referring back to the original literature after a one-time ingestion process.

## Related products
- Endnote
- Obsidian
- AMiner(which is the most similar)

# Quick Start

## Step1: Add domain
1. Switch to *Entity*, select *Domain*.
2. Adding *Domain* and *Subdomain*.

Note: The main domain is used to describe the category, such as NLP、CV and so on. The subdomain is used to describe a specific interest, such as LLM、compiler security, and so on.

## Step2: Define the problem
1. Select *Tech Entity*, check the *Problem* or *Scenario*.
2. Adding proper entities.

Note: The problem is used to describe a *chanllege*, and the scenario is used to describe an *aspect*.

## Step3: Add proper entity
check other items in the *Tech entity*, and add proper entity.

- Reseach Object: the "primitive" of a research, such as a data structure, a model layer, and so on.
- Algorithm: As the name suggests, transform the input into the output.
- Improvement: As the name suggests, improve an object and advance.
- Contribution: A complete summary of a design, including proposing objects, algorithms, or improvments. A contribution is the solution to a scenario.

## Step5: Add signatures
Switch to the *Signature*, and add proper authors and corresponding affiliations.

## Step6: Add article
Switch to the *Article*, follow the wizard to adding articles. The *Profiles* step records the article's own versions or database records (one profile is marked primary); the *Citations* step edits each profile's citation list. A citation can reuse an existing profile from the library or add an external work that is not in the library yet.

## Step7: Exploring the entities.

> Prelude: Make sure you have added enough articles, so that at least one improvement is present.

1. Switch to the *Search*, select the *Entity Improvement Path*.
2. Select one entity to search.
3. The improvement path of this entity is present.

## Step8: Explore citation statistics
Switch to *Citations* to inspect citation counts at article, profile, signature and author level.

# Testing

- `npm test` runs the backend Jest tests, including SQLite schema upgrades and the database `stateversion`.
- `npm run test:e2e` builds the renderer and runs the Electron end-to-end test with Playwright. It launches the app against an isolated temporary `userData` directory and database, so it does not touch your real data.
- `npm run test:all` runs both suites.

The Electron E2E test needs a display (use `xvfb-run` on Linux) and a `better-sqlite3` build compatible with Electron. For isolated test runs, set `KOTOMIREF_USER_DATA` (Electron userData directory) and `KOTOMIREF_DB_PATH` (SQLite database path).

# Data model migrations

The database stores its data model version in the `meta` table (`stateversion`) and its applied-migration ledger in `schema_migration`. On database open, `electron/db/sqlite/init.cjs` runs `runMigrations()`:

- a missing or older `stateversion` runs all pending migrations up to `0.2.0-20261216`;
- a database already stamped with the target version but missing a migration ledger entry is repaired by running the unrecorded migration;
- a database newer than the app is rejected.

The `0.2.0-20261216` migration adds the stable Reference profile id (`refProfileId`), canonicalizes reusable Signature nodes, and moves citations into `ProfileCitation` relations (citing profile → cited profile). Legacy `ArticleRefEntry` relations with role `cited` are converted into `ProfileCitation` relations from the article's primary self profile; `ArticleRefEntry` now links an article to its own profiles (`refEntryRole = self`). Migration code and tests live under `electron/db/sqlite/`.

## Profiles, signatures and citations

- An article (work) has one or more **profiles**. A profile is a `Reference` node and may be a self profile of an article or an external profile that is only cited.
- A **signature** is an author–affiliation pair. Signatures are reused across profiles.
- Citations are **profile → profile** relations: every profile owns its own citation list. When a citation targets a work already in the library, the existing profile is reused; otherwise a new external profile is created.
- Citation statistics are derived from these relations:
  - profile `citedByCount`: distinct citing works that cite the profile;
  - article `citedByCount`: distinct citing works citing any of its self profiles;
  - signature `profileWeightedCitedBy` (sum over its profiles) and `dedupCitedBy` (distinct citing works);
  - author `citedByCount`: sum of article counts over works where the author appears through signatures.

The Electron E2E suite covers migration scenarios, profile/signature creation and reuse, per-profile citation entry/update, citation aggregation, and the *Citations* page.
