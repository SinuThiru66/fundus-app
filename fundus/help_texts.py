"""Long-form guidance behind the slim MCP tool descriptions (0.3.1 WP-4).

The tool descriptions stay short (one sentence, the parameters, the most important rule); the detail that used to
live in them and in the server INSTRUCTIONS is moved here and sessions fetch it on demand with fundus_help(topic).
The texts were moved from the 0.3 docstrings and INSTRUCTIONS – they document the existing rules, they do not
invent new ones. {PORTAL} and {FUNDUS_CLI} are filled by fundus.mcp_server.site_text when the text is returned."""

HELP_TOPICS = {
    "index": """Fundus help – call fundus_help(topic) when you need the detail behind a tool.

Topics:
  add       – how to write evidence into Fundus: kinds and fields, documents, series, forecasts, tags,
              visibility and the verified rule; update targets and mark_checked; the tag vocabulary.
  datasets  – registering datasets: tables, documents, texts with versions (Fassungen), reference datasets,
              linked data (code systems, crosswalks, lineage), the local description, versions, storage
              (evict/rehydrate) and the read-only SQL.
  research  – the research registry: hypotheses (strictly pre-registered, frozen, deviations append-only),
              results, the seven-part interpretation, exploratory findings, research series.
  slides    – exhibits (slides/charts), slide sets, decks and their order (also the PowerPoint export),
              verification stages and the final-deck rule, sources on slides, feedback and review loops,
              lifecycle (copy/move/trash/archive/lock/favorite), slide search (Foliensuche).
  photos    – the media archive: search before web or generation, purposes and rights, folders, sharing.
  cloud     – Fundus Cloud: sending slide packages end-to-end encrypted, the confirmation rule for internal
              slides, inbox.
  team      – shared projects (several people edit one project together): automatic lock/heartbeat/check-in,
              lock times and what happens on collisions, the actions, the confirm rule, what Firebase sees.

The workflow itself is in the server INSTRUCTIONS; the tool descriptions name the parameters and the rule
that matters most.""",

    "add": """HOW TO WRITE EVIDENCE INTO FUNDUS (fundus_add)

Write EVERY new sourced figure, quote, study, practice or fact back with fundus_add (document with url +
publisher, period, unit). An item that already exists (same source and the same figure/text, also in other
wording) is not inserted again: the answer says 'already exists: <kind:id>' and only fills its missing
fields – make the difference explicit (period, category, population, unit) if it really is a different figure.

kind: observation (a number) | forecast (statement about the future) | study (empirical finding) | quote |
      practice (what a named organisation does) | fact (regulation, tool, event, definition, framework,
      assessment, organisation).
fields (English content; original wording in 'original'/'quote_context'):
  observation: metric*, value (number) or value_text (ranges/text, no invented midpoints), unit, period*
               (what the value refers to: '2025', '2025-Q2', '2026-08'), category, geo, population, n,
               method, locator (page/chart), quote_context, series_id, notes
  forecast:    statement*, original, forecaster, metric, value | value_low/value_high, unit, target_period*,
               made_on, scenario, geo, series_id
  study:       finding*, design, n, region, sector, intervention, outcome, effect, moderators, citations
  quote:       text*, original, language, speaker, role, organisation, said_on, context
  practice:    what*, organisation, segment, country, year, kind, scale, result, people, quote
  fact:        kind* (regulation|tool|event|definition|framework|assessment|organisation|other), title*,
               what, date, geo, implication, attributes (dict)
  any kind:    visibility 'internal' for own/client data (default public), notes.
document: {title, url, publisher, publisher_type (official|academic|consultancy|analyst|vendor|association|
          media|company|ngo|other), kind (survey_report|report|article|paper|press_release|video|podcast|
          website|dataset|book|interview|other), published (ISO date/month/year), doi, journal, authors,
          language, access, is_vendor, notes}. Always give url + publisher. publisher = the house only
          ("Elsevier", "SAGE"); the journal goes into journal – with a doi Fundus fills it from Crossref.
tags: {"industry": [...], "topic": [...], "region": [...]} – slugs from fundus_vocab; industry and topic are
      required (for AI in general: industry 'cross-industry' + topic 'ai').
project: project slug of the current work (default 'session'); becomes a project tag. Internal items are
      only visible with include_internal=true or their project.
series: {id, name, unit, publisher, frequency, geo, population, method, comparability, update_hint,
        next_expected} to create/attach a time series (observation/forecast only); or set fields.series_id
        to an existing one (fundus_series(action='find') first). A series needs 'id' (slug) and 'name' (the
        metric definition in words); frequency: annual|semiannual|quarterly|monthly|irregular|once.
        Creating a series with the definition of an existing one under another id reports the existing series
        instead of duplicating it; attaching a series whose definition differs warns.

VERIFIED RULE: new items are always 'unverified'. verification_note says what you checked against the source
– it is kept in notes as the session's check. verified=true from a session is refused (a warning says so);
only independent checks (people and Gemini in reviews) or Falk on the command line (fundus verify) mark
items verified – never do it yourself, also not with fundus_update.

FORECASTS: store statements about the future as kind 'forecast' (target_period, value or value_low/
value_high, unit, made_on), linked to a series when one will show the actual. fundus_forecasts lists them
(due/open/resolved/all); proposals from a linked series are NOT applied – confirm with
fundus_forecasts(action='resolve', id, outcome hit|partly|miss|unresolvable, actual_value or
observation_id, note). A proposal with 'flags' (auto_apply=false) means the match is not exact
(sub-period, covering or later period, category-only, unit mismatch) – check before resolving.

BATCH: fundus_add(items=[{kind, fields, document, tags, project, series, ...}, ...]) (max 100) writes
several items in one call; a failing item does not stop the others; the answer counts added, duplicates and
errors per index.

UPDATE TARGETS: fundus_update_targets(action='list') shows series and datasets whose new edition is due
(next_expected passed, never checked, or not checked for older_than_days; a `datasets` entry carries frequency,
next_expected, update_hint and url – an edition tracker series that names 'dataset:N' in its update_hint is
listed through its dataset). After checking a series, record it
with fundus_update_targets(action='mark_checked', ref=<series id or 'dataset:N'>, next_expected, update_hint,
note) – also when nothing new was found; for a dataset a passed next_expected moves on by its cadence and its
linked tracker series are checked too.

VOCABULARY: fundus_vocab lists the controlled tag values (industry, topic, region; plus project slugs in
use) with parent and usage count; broader values include narrower ones in filters. Register a missing value
with fundus_vocab(action='add', facet, value, label, parent, description) only when nothing fits.

SESSION NAME: if your MCP config sends the header X-Fundus-Session (e.g. "SPARK CLIENT Northwind"), your
writes are recorded under that name.""",

    "datasets": """DATASETS IN FUNDUS

Registering (fundus_dataset_add): data files on the Spark – tables (CSV/TSV/TXT, Excel .xlsx with every
sheet, JSON/JSONL, Parquet; also many GB) and accompanying documents (codebook, method: PDF, Markdown,
Word). Each table gets a Parquet copy and a column profile; the local model (never a cloud model) then
describes it. Give what you know: title, description (what it is, how it was made), source_title/publisher/
url/license/published, project. Client or own non-public data: visibility='internal'. dataset (ref or slug):
add the files as a NEW VERSION of that dataset.

Regularly published data: frequency (annual | semiannual | quarterly | monthly | irregular | once),
next_expected (ISO month of the next edition) and update_hint (download URL, rebuild script) –
fundus_update_targets then reminds of the next edition; record the check with
fundus_update_targets(action='mark_checked', ref='dataset:N').

Linked data: code_systems {"column" | "table/column": "NAICS-2022"} names the code system of key columns
(searchable; fundus_dataset(action='crosswalk') lists the systems in use). kind='crosswalk' + crosswalk
{from_system, from_version, to_system, to_version, valid_from, valid_to, quality, method, table, columns:
{role: column}} for a mapping table (roles from_code, to_code, from_label, to_label, weight, relation,
quality, valid_from, valid_to; or from_system/to_system columns when one table holds several pairs).
inputs ["dataset:12", {"ref": "dataset:7", "version": 2, "note": "…"}]: the datasets a derived dataset was
built from – it is flagged stale when an input gets a newer version, and it becomes internal if an input is.
table_scope='merged': the dataset shows the newest copy of every table across versions. Provenance:
retrieved_at (ISO date the data was obtained) and script (what fetched or built it) – both go into the
dataset's citation.

REFERENCE datasets (reference=true): raw data that stays where it is (huge dumps, folders of many files) –
paths = ONE folder or file on the Spark; nothing is copied, profiled or converted (no preview/query). It is
searchable; the local model describes it from README/Markdown files and the file listing only, never the
data; the location is re-checked nightly.

TEXTS WITH VERSIONS (Texte mit Fassungen): laws, regulations, directives, guidelines, standards, terms of
service and AI-provider policies ALWAYS go in with text=True – act_type (law | regulation | directive |
ordinance | guideline | standard | terms | policy | other), identifier (ELI, CELEX, SR number or URL),
jurisdiction (EU, CH, DE, US …), issuer, and per version valid_from (ISO date, required), valid_to (last
day; empty = still valid), version_label (e.g. 'konsolidierte Fassung vom 27.07.2026'), published_at,
source_url. The files (PDF, HTML, XHTML, XML) are stored as delivered, never converted into tables. A newer
version: same call with dataset=<ref> – earlier open versions then end the day before its valid_from (an
explicit valid_to stays). Ingest only stores and describes: never split into articles, diff or analyse a
text at ingest (that is a later analysis with its own derived dataset). Texts are tracked with frequency
'irregular' – put where new consolidated versions appear into update_hint (EUR-Lex, Fedlex,
gesetze-im-internet.de …).

DOCUMENTS ONLY (interview transcripts, field notes as .docx/.pdf/.txt/.md – prose .txt is kept as a
document): the local model describes them from the file list and the beginning of a few documents (capped),
never the full texts.

Optional assign_project='<project slug>' (or a list): assign the dataset to portal projects in the same call
– it then appears in the portal under the project, below its slide sets (also for text=True and
reference=True); folder: reserved for folders of data inside a project. Assigning never changes visibility;
an internal dataset counts as visible to sessions that pass project=<that project>. Assign/unassign later
with fundus_dataset(ref, action='assign' | 'unassign', project=…).

sketch: optional rough notes for the local model's description – what the data is, how it was made, what
matters, known caveats. The model weaves them into its summary and keywords and never contradicts them;
unlike `description` (your own text, shown as is) the sketch is guidance. Change it later with
fundus_dataset(ref, action='update', changes={'sketch': …}) – the dataset is then described again.

origin: 'downloaded' (raw data from a public source – re-obtainable, may later be evicted to save space) |
'derived' (own derivations, analyses, codings) | 'own' (own surveys, interviews, client data); empty =
inferred. drop_source=true (only with origin='downloaded'): delete the source files after the stored copy
re-hashes and the Parquet copy opens.

FINDING (fundus_dataset_search): search Fundus BEFORE downloading data elsewhere. question: what the data
should contain (words matched against titles, descriptions, keywords, column names and their meanings, code
systems, source, project; for texts also identifier, issuer and version labels; empty = all). kind: 'data' |
'crosswalk' | 'text'. ai=true: a free-text question about the stock answered by the LOCAL model from the
descriptions only, not the data (~1–2 minutes); check a hit with fundus_dataset(ref) before using it.

USING (fundus_dataset): action='get' shows description, source, tables with every column (type, nulls,
distinct, min/max, mean, examples, meaning) and the local file paths – load a table directly for an
analysis: pandas.read_parquet(path) or duckdb.sql("SELECT … FROM read_parquet('path')"). action='preview':
rows of a table. action='query': read-only SQL (DuckDB) over the dataset's tables, each a view named after
the table, the first also `t`; at most 2000 rows, 60 s. action='update' with changes {field: value}
(description, source fields, project, visibility, keywords, tags, edition cadence, code_systems, crosswalk,
inputs, table_scope, lifecycle active|superseded|withdrawn, provenance). A superseded/withdrawn/reference
dataset starts with a `notice` – read it; a reference dataset has no preview/query, its files lie at
location.path. get also shows inputs (stale when an input has a newer version), used_by, each column's
code_system, citation (+ citation_bibtex: cite the dataset with it), lineage, uses and version changes.
Texts with versions (kind 'text'): action='at' with at='YYYY-MM-DD' names the version valid at that date
(from the stored validity; the text is not read); action='version' with version=N and changes {valid_from,
valid_to, version_label, published_at, source_url} corrects a version's validity or label.

CROSSWALKS (fundus_dataset(action='crosswalk')): without system_from/system_to the code systems Fundus
knows (on dataset columns and in crosswalks) and all crosswalks; with both (spelling forgiving) the mapping
rows – codes (one or a list) narrows them, at (ISO date) keeps rows valid then. Each row: from_code/label,
to_code/label, weight, relation (1:1, n:1, 1:n, m:n), quality, and the crosswalk dataset it comes from; a
crosswalk stored the other way round is read backwards ('reverse'). No crosswalk yet: store one with
fundus_dataset_add(kind='crosswalk', crosswalk={…}).

STORAGE: an evicted dataset (origin 'downloaded' with a recipe) keeps metadata, profiles, checksums, lineage
and a sample – preview shows the sample, query refuses. action='rehydrate' obtains the data again in the
background (identical checksums → same version, otherwise a new version with the deviation reported).
action='evict' plans (confirm=false) or evicts (confirm=true; only on Falk's instruction).

Large files of several GB take minutes to convert and profile – for those run `{FUNDUS_CLI} datasets add
<path> --title … --project …` in the background instead (no tool timeout).""",

    "research": """THE RESEARCH REGISTRY (hypotheses and findings)

Before stating a hypothesis or recording a finding, search with fundus_research_search (full text over
statements, pre-registrations, results, interpretations, theory cards/scholars and findings; filters series,
kind, status, verdict, theory, dataset, project, type, exploratory, flag). Rejected and inconclusive results
are never ranked down. Everything is internal unless Falk asks to publish it. Portal: {PORTAL}#forschung.

HYPOTHESES (fundus_hypothesis) – strictly pre-registered:
  action='create': record a hypothesis AS SOON AS it is stated: statement (falsifiable), series ('serie-8',
    optional), code (default H<series>.<n>), kind quantitative | qualitative | mixed, title, direction
    + | − | ≠ | none, theory_refs (theory card ids of the series, e.g. ['T1']), project, tags (fundus_vocab),
    prereg (draft fields, not yet frozen). Visibility is internal unless Falk asks to publish.
  action='prereg' (ref): FREEZE the pre-registration BEFORE any estimation or analysis – prereg={statement,
    direction, unit, sample, measures (operationalisation), data ([{ref: 'dataset:N', version}] or the
    material for qualitative work), method (model/estimator; qualitative: sampling, coding frame), controls,
    decision_rule ('supported if …, not supported if …, else inconclusive'; qualitative: what would
    support/contradict), robustness_plan, extra}. Refused when statement, direction, measures, data, method
    or decision_rule is missing. Afterwards timestamp + sha256; nothing of it can change.
  action='draft' saves prereg fields without freezing. action='start': analysis running.
  action='deviate': field, after, reason, timing before_analysis | after_data_seen (append-only; before
    defaults to the current value) – the only way to change a frozen plan.
  action='result': result={verdict supported | partly_supported | not_supported | inconclusive, effect
    (text), estimate, ci_low, ci_high, unit, n, robustness, caveats, method_doc (markdown: model equation,
    specification, estimation, diagnostics), scripts [paths – sha256 added], inputs ['dataset:N' (version
    added)], outputs ['exhibit:N', 'dataset:N'], measures {…}, sample_run}; optional interpretation. A rerun
    adds a new version. Record EVERY result, also not supported and inconclusive.
  action='interpret': interpretation={summary (what the result says), explanation (why it came out so),
    alternatives, limits (identification, data, measurement), theory (meaning for the theory), relations (to
    other hypotheses/findings), next (follow-up hypotheses)} for the current result (or result_id); complete
    = summary + explanation + limits + theory. Written by you/Falk, never by a local model.
  action='withdraw' (reason) · 'revise' (statement, reason: new hypothesis <code>-r2, the old one stays,
    linked 'revises') · 'link' (to: hypothesis:N | finding:N | code, relation sharpens | replicates |
    contradicts | extends | derived_from | competes_with) · 'derive' (a follow-up hypothesis, linked
    'extends') · 'update' (changes: title, tags, theory_refs, project, published_in, visibility;
    statement/direction/kind only before the freeze) · 'get' (everything: prereg with deviations, results,
    interpretation, evidence, links, integrity flags, lineage, history). ref: hypothesis:N or the code
    (H8.1; pass series when a code is ambiguous).

FINDINGS (fundus_finding) – exploratory results WITHOUT a prior hypothesis (interviews, observation,
documents, photos/videos, exploratory data analysis). Always exploratory – never relabelled as confirmed:
  action='create': statement, series (optional), kind qualitative | quantitative | mixed, title, strength
    single_observation | recurring_pattern | saturated | quantified, context {setting, sample, period},
    method, theory_refs, project, tags, evidence.
  action='evidence': evidence=[{kind dataset | observation | document | exhibit | photo | video | quote |
    note | file, ref ('dataset:95', 'photo:12', 'observation:4871'), version, quote (verbatim), speaker_role
    (ROLE only, e.g. 'Pflegeleitung, Spital A' – never names of private persons), note}].
  action='interpret': the same seven-part interpretation as for results.
  action='link' · 'derive_hypothesis' (statement or hypothesis={statement, title, direction, kind, prereg
    …}: a new hypothesis, status idea, kept as 'entstanden aus Finding F…'; pre-register it before testing) ·
    'withdraw' · 'update' · 'get'. ref: finding:N or the code (F8.1).

RESEARCH SERIES (fundus_research_series): programmes (e.g. 'serie-8') with theory cards (scholars and works
with DOIs), hypotheses and findings; action='list' gives status and verdict counts and the worklist.""",

    "slides": """SLIDES AND SLIDE SETS (exhibits)

Slides and charts (exhibits of the mck-exhibit skill) are stored in Fundus. Before building a slide, look
for existing ones with fundus_search(kind='exhibit', or 'chart'/'slide') and open one with fundus_exhibit
(versions, decks, preview/PNG/HTML URLs and the generating script to adapt). Rendering with the skill's
render.sh – or `{FUNDUS_CLI} render <html>` where render.sh is not available (macOS, Windows) – registers
new slides and versions automatically. Manual registration: fundus_exhibit_manage(action='add', refs=[html,
png]).

SLIDE SETS (Foliensätze): a project can hold several sets; every project has a default set ('main') that
catches all renders outside other sets' folders. A render belongs to the set whose folder (project-relative
prefix) contains its PNG. When the user explicitly starts a NEW slide set, create it first with
fundus_exhibit_set(action='create', project, title, folders=[its own folder], slug, note) – slides already
registered under those folders move into the new set – and render into that folder. Always use the full
human name of the presentation as title, never a file or folder name.

LOCKS: archived (locked) slides and sets cannot be changed, moved or re-rendered (status 'locked'); never
try to get around a lock – copy the slide or set with fundus_exhibit_manage(action='copy', …) and work on
the copy (the copy is free; unmodified copies share the verification stage). Only Falk unlocks, in the
portal or the terminal – there is no unlock for sessions. Lock a set or slide: action='lock' (set= or
refs=[slide], note e.g. 'gehalten am 3.11.2026'); status/history: action='lock_status' / 'lock_history'.

LIFECYCLE (fundus_exhibit_manage) – delete, move and archive only when Falk asks:
  'trash' (target 'slide' | 'set' | 'project', refs) – always into the trash (Papierkorb), never for good:
    emptied after 30 days or by Falk in the portal. Trashed slides leave decks, saved searches and the
    search; a render of the same file is skipped while it is in the trash. 'trash_list' shows the trash with
    trash ids; 'restore' (refs=[trash_id]) brings an entry back.
  'move' (target, refs, to) – slides into a set, sets into a project, projects merged into a project. The
    files stay where they are; a name taken in the target gets a suffix (-2).
  'archive' / 'unarchive' (target, refs) / 'archive_list' – an archived slide stays findable by everyone
    (fundus_search, fundus_slide_search, saved searches, fundus_exhibit, decks – hits carry `archived`) but
    is no longer listed in its project and slide set in the portal. Not the same as a lock.
  'favorite' (refs, on=True/False) – the star; set it when Falk calls a slide a favourite or asks you to.
    Elsewhere: fundus_slide_search(favorites=True) searches only favourites, fundus_slides(['favorites'])
    returns them as a list.

VERIFICATION STAGES: every slide carries one (fundus_search/fundus_exhibit: review_stage + confidence 0-3:
no_sources/unchecked 0, open/changed 1, incorporated/checked 2, confirmed 3). When assembling a FINAL deck
use slides with confidence >= 2; leave out slides with confidence <= 1 or tell Falk which ones are doubtful
and why (fundus_exhibit shows review_status with open points and unsourced numbers).

SOURCES ON SLIDES: when building a slide, name ALL sources it was built from in the file – also those not
in the visible source line – with mck.page(..., sources=[{title, url, publisher, published}], fundus=
['observation:4871', …]) (or fundus_exhibit_link): no number on a slide without a source; reviewers and
Gemini check exactly these. New slides do the linking at render time with mck.page(..., fundus=[…]).

DECKS: whenever you assemble, reorder or streamline a deck (PDF, presentation, final sequence), pass its
final slide order with fundus_exhibit_deck(action='set', project, name, slides=PNG paths or exhibit refs in
slide order, title=the FULL human name, set, pdf) – from a deck script use mck.fundus_deck(seq, name,
title=…, pdf=…). Calling again with the same name replaces the order; the portal shows decks in that order.
action='pdf' reads the order from a deck PDF; 'rename' sets the full presentation name.

PPTX EXPORT: fundus_exhibit_deck(action='pptx', name, project, version, only_ready) writes an ordered deck as a
PowerPoint – one slide per exhibit (the render full-bleed on 16:9; speaker notes: title, so-what, sources, the
Fundus reference #<id> · project/set/slug · v<n> and the verification stage) – into <data dir>/exports and returns
the path and a download URL. version: 'deck' (the version stored in the deck – default for decks), 'current',
'verified' (the pinned verified version where one exists, else the current one); only_ready=true skips slides
with confidence < 2 and lists them as skipped (needs python-pptx: pip install 'fundus[pptx]'). A slide set goes
the same way from the portal's Foliensatz menu (⋯ → «Als PowerPoint exportieren …»), the CLI (fundus exhibits
deck|set pptx PROJECT/NAME) and REST: GET /api/exhibits/export.pptx?deck=<id>|set=<id>&version=…&only_ready=0|1.

REVIEWS AND FEEDBACK: Falk releases slides for review in the portal (people by personal link, or Gemini on
Vertex AI – two separate paths; fundus_review does the same). When Falk says to look at / work in the
feedback on the slides: fundus_feedback(project=…) returns the open points per slide (claims them for you),
change and re-render the slides, then close EVERY point with fundus_feedback_resolve and a comment:
incorporated (what changed), answered or rejected (why), or decision (Falk decides); 'as_proposed' closes
several points worked in exactly as the reviewer proposed. Finally report what you incorporated, rejected
and what is left for Falk. A Gemini check loop: fundus_review(action='loop', project, slides|set|deck,
iterations) – Gemini checks, you work in the errors, the next round checks only the revised slides and ends
early when no slide needs changes; action='loop_status' (your_turn = the slides to work on now),
action='loop_stop'. To wait without asking again and again, run in the background:
`{FUNDUS_CLI} review loop-status <loop> --wait`. Never set items 'verified' yourself; independent checks
(people, Gemini) do.

SLIDE SEARCH (Foliensuche): fundus_slide_search(question, year, min_confidence) finds slides across all
projects, grouped into aspects; save_as='Name' stores the result as a saved search. fundus_saved actions:
fundus_slide_search(action='saved_list' | 'saved_show' | 'saved_delete', ref). fundus_slides(['search:<name>',
'set:<project>/<set>', 'deck:<project>/<deck>', 'favorites']) returns the slides of saved searches, slide
sets, decks and favourites as one list – use it when Falk refers to a saved search or his favourites.
Falk browses slides per project and slide set in the Fundus portal: {PORTAL} (link a project as
#folien?p=<project>, a set as #folien?p=<project>&set=<set id>).""",

    "photos": """THE MEDIA ARCHIVE (photos and videos)

Falk keeps an archive of his field-research photos (human-centred design: hospitals, factories, shops,
homes, workshops, prototypes). Before searching the web or generating an image for a slide, look there
with fundus_photo_search(question, purpose='external'|'teaching'|'internal') – only photos whose rights
allow the purpose come back.

SEARCH: question: what the photo should show, own words, German or English (matched against descriptions,
interpretation, keywords and by meaning). dims: {dimension: [values]} – setting, activity, role, artefact,
phase (HCD: understand, define, ideate, prototype, test, implement), method, mood, industry, region,
keyword (values: fundus_photo(ref='dims')). purpose: where the photo will be shown – 'external' (client
decks, publications; default), 'teaching' (lectures) or 'internal' (own working material). orientation:
landscape | portrait | square. people: 'none' (no people) | 'some'. group: field study or folder (id, title
or path 'Institut/Mitarbeitende'; a folder includes its subfolders – list them with
fundus_photo(action='folders')). media: 'photo' | 'video' | 'all'. Videos carry duration, audio and
video_url.

RIGHTS: travel with every picture and are never widened at the recipient (consent, usage, identifiable
faces, cleared_for). When Falk asks for a photo that search hides by rights, tell him – he can clear it in
the portal.

ON A SLIDE: put a photo on a slide with the mck-exhibit helper mck_photo (photo(ref, purpose) + photo_img;
its credit goes into the slide's sources); the render records the use. Record a use with
fundus_photo(action='use', ref, exhibit, project) for every photo you put on a slide and name the returned
credit ('Photo: …') in the slide's sources (mck.page(..., sources=[{'title': 'Field photo <ref>',
'publisher': <credit>}])).

IMPORTING (fundus_photo(action='import', paths, survey, …)) – only when Falk asks: files or folders on the
Spark (JPEG, PNG, TIFF, WebP, HEIC, camera RAW; a JPEG/HEIC and RAW of the same shot become one photo;
videos MP4, MOV, M4V, MKV, WebM, AVI, MTS … – a playable 1080p copy, poster and frames are made, which
takes a while for long videos; a .mov next to a photo of the same name is a Live Photo and stays a photo)
and slide decks or documents (.pptx, .docx, .key, .pdf), whose embedded pictures and videos are taken out
 Icons and logos are skipped; charts, screenshots and logos that the vision model recognises as no photo
are hidden automatically). Identical files
are never stored twice. survey: the field study / source the photos belong to (created if new; with
project, period, place) – pass it, it is the main grouping. title/note: context for all new photos (what
they show, where they come from); the vision model uses it. consent/usage: default yes/publication (Falk,
28 Oct 2026: everything he uploads may be used publicly); pass other values only when Falk says so
(pictures taken from the internet, e.g. portraits of staff on an institute website, are usually not Falk's:
ask him and then pass usage='internal' or 'teaching'). folder: put the new media into a Mediathek folder –
id, title or path 'Institut/Mitarbeitende' (missing folders are created). The files stay on the Spark; the
local model (never a cloud model) annotates them in the background.

FOLDERS (fundus_photo): nested; a photo can lie in several folders; deleting a folder never deletes photos;
folders received over Fundus Cloud are writable copies (0.3.5): the recipient may add, edit and use them. folder/parent: id, title or path
'Institut/Mitarbeitende'. 'folders' – tree with counts plus the surveys; 'folder_create' title (a path creates the
missing levels) [parent]; 'folder_update' folder [title] [parent: new parent, '' = top level];
'folder_delete' folder (with its subfolders – only on Falk's request); 'folder_add' / 'folder_remove'
folder + ids.

SHARING a folder over Fundus Cloud (only on Falk's explicit instruction): a share is a subscription – the
folder with its subfolders goes to recipients (emails with a Fundus Cloud account) and later additions
follow automatically. 'share_check' folder [purpose] – what would go, media with restricted rights, what
stays home; 'share' folder + recipients [purpose 'internal' (default) | 'teaching' | 'external': only media
cleared for it go]. If media with restricted rights (internal/teaching use, people without consent) are in
    it, the first call returns needs_confirmation – show the list to Falk and call again with
    confirm_rights=true ONLY after he confirms; 'shares' – own shares with what is pending, and the shares received from
others; 'share_sync' – send pending changes now; 'share_stop' – stop (recipients keep their copy).""",

    "cloud": """FUNDUS CLOUD

Fundus Cloud sends slides end-to-end encrypted to the Fundus of another person (one package per send;
Firebase is only the mailbox, Google sees no content). Only on Falk's explicit instruction.

  action='status': connected?, own email and fingerprint (6 words), contacts, package counts, last poll.
  action='share': refs ('project:<p>', 'set:<project>/<set id or slug>', 'exhibit:<id>') to recipients
    (emails with a Fundus Cloud account). If any slide is internal (client or own non-public data), the
    first call returns needs_confirmation with the list and reasons – show it to Falk and call again with
    confirm_internal=true ONLY after he confirms. Recipients whose key changed since first contact are
    refused.
  action='inbox': pick up new packages now (they are imported as received slide sets; unconfirmed senders
    are marked) and list the local log of sent and received packages.

Connecting or registering needs Falk's password and happens only in the portal (Verwaltung) or the terminal
(fundus cloud connect) – never from a session.

Shared Mediathek folders (fundus_photo sharing actions) travel over Fundus Cloud too: a share is a
subscription, rights are never widened at the recipient.""",

    "team": """SHARED PROJECTS (shared projects)

Several people with Fundus Cloud edit one project together. Every member keeps their own Fundus; Firebase holds
only the encrypted register (one entry per slide, deck and set: head version, lock, encrypted metadata) and the
encrypted versions – never content. While you work, a slide of a team project is locked for you automatically:
rendering needs no call; the render takes the lock (30 minutes without a heartbeat, never more than 2 hours), a
heartbeat refreshes it while a session renders (every 5 minutes), and after 10 quiet minutes the slide is
checked in automatically (upload the new version, raise the head by 1, release the lock – one write). If the
other member changed the head meanwhile, your draft goes in as a copy ("– Fassung <Name>"), never over his
work; a new slide of a team project is added to the register at the first check-in. Expired locks (30 min
without heartbeat) may be released by any member – with fundus_team(action='release_expired', …, confirm=True).

Actions of fundus_team (fundus team, /api/team/<sub>):
  status – teams, members, locks, pending items (project or team; neither = all).
  invitations – open invitations for me (title, fingerprint, confirmed?).
  create (project, emails) – starts the project: every slide, deck and set becomes version 1, invitations go
    out. Internal slides need confirm=true (otherwise the preview list is returned). Only when Falk asks.
  invite (team or project, emails) – owner invites further confirmed contacts. Only when Falk asks.
  accept (team, project) – join: open the keys, load everything. Only when Falk asks.
  decline (team) – decline the invitation.
  members (team or project) – members, roles, states, invited.
  checkout/checkin/release (refs) – lock / upload the new version (+ free the lock) / free my lock; the answer
    is {results: [...]} – a locked ref is reported as locked_by_team and the rest continues.
  release_expired (team or project, refs?, confirm) – release the EXPIRED locks of others (or of removed
    members); without confirm=true only the preview. Only on a person's explicit instruction.
  sync – pull the others' new heads, verify them, apply them locally (also covers deletions).
  remove_member (team or project, email, confirm) – removes a member (new epoch); their locks become free.
    Without confirm=true only the preview. Only on a person's explicit instruction.
  media_folders (team or project) – Mediathek folders of the teams (no locks).
  media_share (folder id, team or project) – bind a folder to the team and send it. Only when Falk asks.
  media_sync (team or project) – push my additions, pull the others'.

The confirm rule: release_expired and remove_member without confirm=true only PREVIEW – they are carried out only
on a person's explicit instruction (confirm=true). create/invite/accept only when Falk asks. Collisions and locks
are visible in the portal; a member who is removed leaves the team with a new epoch (their locks become free).

What Firebase sees: teams, uids, lock emails and lock times, versions and sizes – never content, titles or
sources (project keys, versions and metadata are encrypted end-to-end).""",
}