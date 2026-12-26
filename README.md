# GG.deals: Besitz über alle Plattformen

Userscript für Violentmonkey. GG.deals führt jede Plattformfassung eines Spiels als eigenen
Eintrag, zum Beispiel `hades`, `hades-xbox-pc`, `hades-ps4-ps5` und `hades-nintendo-switch`.
Den Besitz merkt es sich je Eintrag. Wer Hades auf Steam hat, sieht die PS5-Fassung deshalb
weiter als normalen Deal.

Alle Fassungen tragen aber denselben Titel plus Plattform: „Hades“, „Hades Xbox & PC“,
„Hades PS4 & PS5“. Darüber verknüpft das Skript sie:

1. Es kennt deine GG.deals-Sammlung (Titel und Adresse je Spiel).
2. In allen Listen vergleicht es den Titel ohne Plattform mit deiner Sammlung. Fassungen, die du so
   schon besitzt, graut es aus und hängt ein Abzeichen wie `✓ PC` an den Titel. Wahlweise blendet es
   sie ganz aus.
3. Auf der Spielseite einer solchen Fassung zeigt es einen Hinweis mit Verweis auf die Fassung,
   die du besitzt. In den Plattform-Reitern bekommen deine eigenen Fassungen einen Haken.

Spielseiten ruft es nie selbst ab. Öffnest du eine, merkt es sich deren Plattform-Reiter; die gehen
dem Titelvergleich vor.

## Einrichten

1. Violentmonkey installieren und das Skript von hier öffnen:
   [gg-deals-besitz-ueberall.user.js installieren](https://raw.githubusercontent.com/Dobbelklick/GGDealsBesitzUeberall/main/gg-deals-besitz-ueberall.user.js)
2. Bei GG.deals anmelden, eine beliebige Seite öffnen und im Bedienfeld unten links auf „Jetzt abgleichen“
   klicken.

Der erste Abgleich liest die ganze Sammlung, etwa 12 Sekunden je Seite mit 48 Einträgen (bei 8.000
Einträgen gut eine halbe Stunde). Du kannst dabei weiter auf GG.deals surfen.

Neue Fassungen holt Violentmonkey selbst über `@updateURL` und `@downloadURL` aus diesem Repository. Der
gespeicherte Stand bleibt dabei erhalten.

## Im Betrieb

- Einmal am Tag liest das Skript beim Besuch von GG.deals die neuesten Einträge deiner Sammlung,
  meist eine einzige Seite. Das läuft still. Klappt es nicht, versucht es das Skript am nächsten Tag
  wieder und wartet nicht in einer Schleife.
- Spiele, die du aus der Sammlung entfernst, verschwinden erst mit „Sammlung ganz neu einlesen“.
- Unten links sagt ein kleines Widget, ob ein Abgleich nötig ist: grüner Punkt für „Kein Abgleich
  nötig“, gelb für „2 neue Spiele entdeckt“ oder „Abgleich fällig“. Ein Klick öffnet das Bedienfeld.
- Neue Spiele entdeckt es ohne Abruf: GG.deals hakt eigene Spiele in den Listen selbst ab. Taucht dort
  eines auf, das dem Skript fehlt, übernimmt es das Spiel sofort und empfiehlt einen Abgleich, weil
  meist noch mehr dazugekommen ist. Neues, das du auf keiner Seite siehst, findet erst der Abgleich.
- Im Violentmonkey-Menü stehen: Neue Spiele abgleichen, Sammlung ganz neu einlesen, Anhalten,
  Ausgrauen/ausblenden umschalten, Status zeigen, Widget anzeigen/verstecken, Gespeicherte Daten löschen.

## Drosselung

Zwischen zwei Seiten der Sammlung liegen 10 bis 14 Sekunden, auch über Seitenwechsel und Tabs hinweg.
Bei 4 bis 7 Sekunden bremste GG.deals am 25.12.2026 nach 60 Seiten (HTTP 429). Fassung 1 rief je
Eintrag der Sammlung eine Spielseite ab, auch für DLC, und lief deshalb ständig in diese Bremse.

## Grenzen

- Die Markierung gibt es nur in diesem Browser. Preisalarme, E-Mails, die GG.deals-Erweiterung
  und die Ignorierliste deines Kontos bleiben unberührt.
- DLC und Pakete werden nicht verknüpft, nur Spiele.
- Verschiedene Editionen (Standard, Deluxe) haben verschiedene Titel und gelten als verschiedene Spiele.
- Zwei verschiedene Spiele mit genau demselben Titel hält das Skript für dasselbe, bis du die Spielseite
  einmal geöffnet hast.

## Stand der Prüfung

Fassung 2.0.0 ist am 26.12.2026 mit Chromium auf dem echten gg.deals getestet, angemeldet und mit
nachgebautem Violentmonkey-Speicher (nicht in Firefox):

- Deals-Liste, Suche und Spielseite, breit und schmal, im dunklen Design
- Ausblenden und wieder Ausgrauen
- kurzer Abgleich der neuesten Einträge und Verhalten bei HTTP 429 (nachgestellt)
- Titelzerlegung an einer Sammlung mit 4.666 Spielen: Plattform immer richtig erkannt
- Titelvergleich gegen die Plattform-Reiter an 14 zufälligen Spielen: keine Abweichung. Nur vier davon
  haben überhaupt mehrere Fassungen, die Stichprobe ist also klein.

Das Widget (Fassung 2.1.0) ist am 26.12.2026 an einer nachgebauten Liste getestet, nicht auf gg.deals
selbst: alle Zustände, hell und dunkel, 420 und 1000 Pixel breit, Öffnen, Schließen und Abgleich.

Nicht erneut getestet: das helle Design (die Darstellung ist seit Fassung 1 unverändert) und „Sammlung
ganz neu einlesen“ über alle Seiten.
