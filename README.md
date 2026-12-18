# Music Generator DaVinci Resolve Plugin

Eine Workflow-Integration-Leiste für DaVinci Resolve Studio, die die laufende Music-Generator-Desktop-App per MCP fernsteuert.

**Demo-Video (1:18, englisch):** [media/demo.mp4](media/demo.mp4)

## Was die Leiste kann

- **Musik zur Szene** analysiert auf Wunsch ein oder mehrere Standbilder und bietet zwei Instrumentalvorschläge an.
- Prompt, Stil, Instrumental, Versionen (1–10, so viele nimmt die App pro Auftrag an)
- Dauer automatisch: In/Out der aktuellen Timeline, sonst Timeline-Länge. Aufgerundet plus 3 s Reserve, begrenzt auf Minimum/Maximum des aktiven Modells.
- „Generieren“: `generate_music` → `get_song` → jede fertige Version sofort als WAV in den Musikordner des Projekts kopieren (`… v01`, `… v02`) → am Ende Import in den Bin „Music Generator“. Scheitert eine Version oder wird abgebrochen, bleiben die fertigen erhalten.
- Optional: alle Versionen am Playhead untereinander auf freie Audiospuren legen (je Version eine Spur, fehlende werden als Stereo-Spur angelegt), zum Durchhören per Solo. Sonst wird an der Timeline nichts verändert.
- Speicherort: immer beim Projekt. Resolve-Projekte haben keinen Ordner, deshalb wird er aus den Medienpfaden abgeleitet (gemeinsamer Ordner, darüber der erste mit Musikordner bzw. der mit dem Projektnamen). Vorhandener Ordner `MUSIK`/`Musik`/`Music`/`05_MUSIK` … wird genutzt, sonst wird `MUSIK` angelegt. Pro Projekt in der Leiste überschreibbar.
- „Aus der Bibliothek holen“: fertige Songs der App ohne neues Rechnen ins Projekt kopieren und importieren.
- Zahnrad oben rechts: Verbindung neu einrichten.

## Installieren

Voraussetzung: DaVinci Resolve **Studio** (Workflow Integrations gibt es nur dort), Music Generator mit aktiviertem MCP („Dieser Rechner“, Port 32123).

```bash
./install.sh
```

Das kopiert `plugin/com.rabbitfire.musicgenerator` nach
`/Library/Application Support/Blackmagic Design/DaVinci Resolve/Workflow Integration Plugins/`
und legt `WorkflowIntegration.node` aus dem Resolve-Developer-Ordner dazu (die Datei ist von Blackmagic und nicht im Repo).
Danach Resolve neu starten: **Workspace → Workflow Integrations → Music Generator**.

## Einrichten

1. In Music Generator **Einstellungen → MCP** die Client-Konfiguration kopieren.
2. In der Leiste einfügen, „Speichern“.

Die Verbindung liegt in `~/Library/Application Support/MusicGeneratorResolve/connection.json` (nur für den Benutzer lesbar, 0600). Der Schlüssel wird nie angezeigt, nie geloggt und erreicht die HTML-Seite nicht; alle MCP-Aufrufe laufen im Electron-Hauptprozess (der Server lehnt Browser-`Origin` ohnehin ab). Nie ins Repo kopieren.

## Musik zur Szene

1. In Music Generator unter **Einstellungen → Modelle → Text & Bild → Musik aus Bildern** auf **Installieren und aktivieren** klicken. Das optionale Modell Qwen3-VL 2B benötigt rund 1,55 GB. Hier kannst du die Bildanalyse auch wieder deaktivieren oder das Modell löschen.
2. Ein Musikmodell mit Texteingabe und Instrumentalmodus wählen. In Resolve eine Timeline öffnen und in der Leiste **Aktualisieren** anklicken. Die Funktion benötigt eine lokale MCP-Verbindung und eine Resolve-Version mit [Timeline.ExportFrame](https://wheheohu.github.io/bmd_doc/ResolveAPI/21.1.2/resolve_api/Timeline) und [JPEG-Export als Zeichenkette](https://wheheohu.github.io/bmd_doc/ResolveAPI/21.1.2/resolve_settings/ExportFrameOptions). Bei älteren Versionen bleibt die manuelle Eingabe verfügbar.
3. Video-In und -Out setzen und **1 Bild**, **2 Bilder** oder **5 Bilder** wählen. **Musik zur Szene** entnimmt die Bilder gleichmäßig aus dem markierten Bereich. Ohne vollständige Videomarkierung wird nur das Bild am Playhead verwendet. Der Playhead bleibt stehen.
4. Eine der beiden Ideen anklicken. Prompt und Stil lassen sich weiter bearbeiten. Für die Dauer nimmt die Leiste den Videobereich mit drei Sekunden Reserve, bei einem einzelnen Frame 20 Sekunden. Sie berücksichtigt die Grenzen des aktiven Modells. Die Option für freien Text löst die Bindung an die Szene.
5. Mit **Generieren** die gewählten Versionen erzeugen. Unterstützt das Musikmodell Tempo und Taktart, werden diese mitgegeben. Beim Wechsel der Timeline oder des ausgewählten Bereichs bitte erneut analysieren. Ändert sich die Auswahl während der Erzeugung, bleiben die Dateien im Ausgabeordner und der automatische Import entfällt.

Die Leiste liest erst auf Knopfdruck Bilder und übergibt sie in einer Anfrage an die lokale App. Der Bildexport erzeugt keine Dateien. Aufeinanderfolgende identische Bilder werden einmal ausgewertet. Die App speichert die Standbilder weder im Song noch im MCP-Auftrag. Für die Analyse sind keine weiteren Programme erforderlich.

## Gut zu wissen

- Die Desktop-App ist sandboxed und darf nicht in Projektordner schreiben (`export_file` scheitert dort mit „Operation not permitted“). Deshalb kopiert die Leiste die fertige WAV selbst aus der Bibliothek der App (bei Exportformat `wav` ist das die erzeugte Datei).
- Dafür muss Resolve die Bibliothek lesen dürfen. Liegt sie im App-Container (`~/Library/Containers/de.alphatester.music-generator/…`), blockiert macOS das. Abhilfe: Bibliotheksort in Music Generator in einen normalen Ordner verlegen oder DaVinci Resolve Festplattenvollzugriff geben.
- Die Leiste lädt nie Modelle herunter und ändert keine Einstellungen der App. Sie nutzt das dort aktive Modell und gibt immer einen Titel mit (leerer Titel würde bei ACE-Step ein Titelmodell laden).
- Abbrechen bricht die Songs in der App-Warteschlange ab (`cancel_job`).

## Test ohne Resolve

```bash
node tools/mcp-check.js
```

Liest die gespeicherte Verbindung und zeigt Modell und Grenzen (ohne Schlüssel). Mit `--generate <Ordner>` wird ein kurzer Test-Song erzeugt und exportiert.

Mit `node --test tools/*.test.cjs` lassen sich Bildauswahl, Modellfreigabe, Abbruch und MCP-Aufrufe ohne Resolve, Modell oder gespeicherten Schlüssel testen.

## Aufbau

- `main.js` – Electron-Hauptprozess, IPC, Ablauf
- `lib/mcp.js` – MCP-Client (Streamable HTTP, JSON und SSE)
- `lib/workflow.js` – Modellgrenzen, Dauer, Erzeugen, Warten, Export
- `lib/scene.js` – Videobereich, Zeitbasis und Standbilder
- `lib/scene-score.js` – Verfügbarkeit und Bildanalyse per MCP
- `lib/resolve.js` – Timeline-Infos, Media-Pool-Import, Platzierung
- `lib/store.js` – Verbindung und Einstellungen lokal speichern
- `index.html`, `renderer.js`, `css/`, `alphatester.png` – Oberfläche im Look der Desktop-App

## Lizenz

MIT, siehe [LICENSE](LICENSE).
