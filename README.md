# Storagebot

Ein Mineflayer-Bot, der ein normales Kistenlager zu einem automatischen Lager macht, ähnlich wie ein ME-System aus Applied Energistics 2:

- **Eingabekiste**: Alles, was hineingelegt wird, verteilt der Bot ins Lager. Gleiche Items landen bei gleichen Items, sonst im nächsten freien Slot.
- **Ausgabekiste**: Angeforderte Items holt der Bot aus dem Lager und legt sie hier hinein.
- **Web-Terminal**: Zeigt alle Items wie im AE2-ME-Terminal, mit Suche, Sortierung, Mengendialog, Aufträgen und Protokoll.

Der Bot braucht **keine OP-Rechte und keine Befehle**. Er läuft hin, öffnet Kisten und verschiebt die Items selbst.
Unterstützt werden Kisten, Doppelkisten, Redstone-Kisten und Fässer. Varianten (Verzauberungen, Namen, Haltbarkeit usw.) werden wie in AE2 getrennt geführt.

## Einrichten

```bash
npm install
npm start          # legt beim ersten Start config.json an
```

`config.json`:

| Feld | Bedeutung |
| --- | --- |
| `server` | host, port, username, `auth` (`offline` oder `microsoft`), Minecraft-`version` |
| `storage.corner1/corner2` | gegenüberliegende Ecken des Lagerbereichs; jede Kiste/jedes Fass darin gehört zum Lager |
| `input` / `output` | Position der Eingabe- und Ausgabekiste (dürfen im Lagerbereich liegen, sie werden ausgenommen) |
| `inputPollSeconds` | wie oft der Bot in die Eingabe schaut, wenn er nichts zu tun hat |
| `reach` | Abstand, aus dem er Kisten öffnet |
| `defragIdleMinutes` | räumt automatisch auf, wenn der Bot so viele Minuten nichts zu tun hatte (`0` = aus) |
| `web.host` / `web.port` | Adresse des Web-Terminals (Standard nur lokal: `127.0.0.1:8095`). Mit `0.0.0.0` ist es im LAN erreichbar, **ohne Passwort** |
| `owners` | Spieler, die den Bot per `/msg` steuern dürfen: `get <item> [anzahl]`, `count <item>`, `scan` |

Wichtig für den Aufbau: Der Bot muss jede Kiste zu Fuß erreichen können (Abstand ≤ `reach`). Er baut und gräbt nicht,
er springt nicht über Lücken und öffnet keine Türen. Der Lagerbereich muss innerhalb seiner Sichtweite geladen sein.

## Web-Terminal

- Klick auf ein Item: Menge wählen (±1/10/100/1000, 1 Stack, alles)
- Shift+Klick: einen Stack anfordern, Rechtsklick: ein Stück anfordern
- ⟳ scannt das ganze Lager neu, ▦ räumt auf, ⇩ leert die Eingabe sofort
- Einfach lostippen, dann landet die Eingabe im Suchfeld (sucht auch nach Verzauberungen)

## Aufräumen

Beim Aufräumen legt der Bot angebrochene Stacks einer Sorte innerhalb einer Kiste zusammen. Dann sammelt er jede Sorte in möglichst wenigen Kisten,
nämlich in denen, die schon am meisten davon haben. Das passiert automatisch nach `defragIdleMinutes` Leerlauf, aber nur, wenn es etwas zu tun gibt
und seit dem letzten Aufräumen etwas passiert ist. Über ▦ geht es auch von Hand.

Der Index liegt in `data/storage.json`. Jedes Mal, wenn der Bot eine Kiste öffnet, wird ihr Eintrag mit dem echten Inhalt
überschrieben. Wird von Hand etwas geändert, korrigiert ein Scan (⟳) den Index.
