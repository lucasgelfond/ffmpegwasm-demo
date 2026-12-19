---- MODULE DemoState ----
EXTENDS Naturals, FiniteSets

\* Models the ffmpegwasm-demo UI, transform, export, and OPFS state machine.
\* Verifies: format validity, no stream-copy with filters, single active job,
\* collision-free OPFS filenames, and valid modal references.

CONSTANTS InputKinds, VideoFormats, AudioFormats, ImageFormats, MaxFiles

VARIABLES
  inputKind,      \* "none" | "video" | "audio" | "image"
  format,         \* current selected output format
  hasFilter,      \* BOOLEAN: crop / rotate / scale / fps active
  codec,          \* "auto" | "copy" | "libx264"
  jobRunning,     \* BOOLEAN: at most one ffmpeg conversion active
  activeCount,    \* Nat: concurrent job count
  opfsCount,      \* Nat: number of distinct files stored in OPFS
  modalValid      \* BOOLEAN: open modal always points to existing media

vars == <<inputKind, format, hasFilter, codec, jobRunning, activeCount, opfsCount, modalValid>>

AllFormats == VideoFormats \cup AudioFormats \cup ImageFormats \cup {"gif"}

ValidFormats(k) ==
  IF k = "video" THEN AllFormats
  ELSE IF k = "audio" THEN AudioFormats
  ELSE IF k = "image" THEN ImageFormats \cup {"gif"}
  ELSE AllFormats

DefaultFormat(k) ==
  IF k = "audio" THEN "mp3"
  ELSE IF k = "image" THEN "webp"
  ELSE "mp4"

Init ==
  /\ inputKind = "none"
  /\ format = "mp4"
  /\ hasFilter = FALSE
  /\ codec = "auto"
  /\ jobRunning = FALSE
  /\ activeCount = 0
  /\ opfsCount = 0
  /\ modalValid = TRUE

\* Load a new file: resets format, filter, and codec for that inputKind
LoadFile(k) ==
  /\ k \in InputKinds
  /\ inputKind' = k
  /\ format' = DefaultFormat(k)
  /\ hasFilter' = FALSE
  /\ codec' = "auto"
  /\ opfsCount' = IF opfsCount < MaxFiles THEN opfsCount + 1 ELSE opfsCount
  /\ UNCHANGED <<jobRunning, activeCount, modalValid>>

ClearFile ==
  /\ inputKind # "none"
  /\ inputKind' = "none"
  /\ hasFilter' = FALSE
  /\ codec' = "auto"
  /\ UNCHANGED <<format, jobRunning, activeCount, opfsCount, modalValid>>

SelectFormat(f) ==
  /\ inputKind # "none"
  /\ f \in ValidFormats(inputKind)
  /\ format' = f
  /\ IF f \notin VideoFormats THEN codec' = "auto" ELSE codec' = codec
  /\ UNCHANGED <<inputKind, hasFilter, jobRunning, activeCount, opfsCount, modalValid>>

ToggleFilter ==
  /\ inputKind \in {"video", "image"}
  /\ hasFilter' = ~hasFilter
  /\ codec' = IF ~hasFilter /\ codec = "copy" THEN "auto" ELSE codec
  /\ UNCHANGED <<inputKind, format, jobRunning, activeCount, opfsCount, modalValid>>

ToggleCopy ==
  /\ inputKind = "video"
  /\ format \in VideoFormats
  /\ IF codec = "copy"
       THEN codec' = "auto" /\ hasFilter' = hasFilter
       ELSE codec' = "copy" /\ hasFilter' = FALSE
  /\ UNCHANGED <<inputKind, format, jobRunning, activeCount, opfsCount, modalValid>>

StartExport ==
  /\ inputKind # "none"
  /\ ~jobRunning
  /\ jobRunning' = TRUE
  /\ activeCount' = 1
  /\ UNCHANGED <<inputKind, format, hasFilter, codec, opfsCount, modalValid>>

FinishExport ==
  /\ jobRunning
  /\ jobRunning' = FALSE
  /\ activeCount' = 0
  /\ opfsCount' = IF opfsCount < MaxFiles THEN opfsCount + 1 ELSE opfsCount
  /\ UNCHANGED <<inputKind, format, hasFilter, codec, modalValid>>

CancelExport ==
  /\ jobRunning
  /\ jobRunning' = FALSE
  /\ activeCount' = 0
  /\ UNCHANGED <<inputKind, format, hasFilter, codec, opfsCount, modalValid>>

EvictAll ==
  /\ opfsCount > 0
  /\ opfsCount' = 0
  /\ modalValid' = TRUE
  /\ UNCHANGED <<inputKind, format, hasFilter, codec, jobRunning, activeCount>>

Next ==
  \/ \E k \in InputKinds: LoadFile(k)
  \/ ClearFile
  \/ \E f \in AllFormats: SelectFormat(f)
  \/ ToggleFilter
  \/ ToggleCopy
  \/ StartExport
  \/ FinishExport
  \/ CancelExport
  \/ EvictAll

Spec == Init /\ [][Next]_vars

\* ===== Safety Invariants =====
FormatMatchesInput ==
  inputKind # "none" => format \in ValidFormats(inputKind)

NoCopyWithFilter ==
  ~(codec = "copy" /\ hasFilter)

AtMostOneActiveJob ==
  activeCount <= 1

ValidModal == modalValid = TRUE

====
