# Quick add and shortcuts

## Quick add

Type a whole task in one line; a long one wraps and the box grows, so it stays easy to read and
fix. What PeckList recognises turns into a chip on the line under the text as you type and comes
out of the title; the cross on a chip keeps those words as plain text instead.

```text
Call the vet tomorrow 3pm #pets !high ^Home
```

makes the task **Call the vet**, starting tomorrow at 15:00, tagged `pets`, high priority, in the
list Home.

| Write          | Sets                | Examples                                                                                             |
| -------------- | ------------------- | ---------------------------------------------------------------------------------------------------- |
| A date or time | The start           | `today`, `tomorrow 9am`, `fri`, `next monday`, `oct 30`, `dec 9 at 1700`, `in 3 days`, `fri 9-11am` (a span)          |
| `due` + a date | The due date        | `due fri`, `due by friday`, `due on oct 30`                                                          |
| `every` ...    | How it repeats      | `every day`, `every 3 days`, `every weekday`, `every other week`, `every mon and thu`, `every 2 weeks on tue`, `every month` |
| `#tag`         | A tag (made if new) | `#errands`, `#home/garden`; `#garden` finds `home/garden` when it is the only one                    |
| `!priority`    | Priority            | `!high` `!h` `!1`, `!medium` `!med` `!m` `!2`, `!low` `!l` `!3`, `!none` `!0`                        |
| `^list`        | The list            | `^home`, `^groc` (the start of a name is enough)                                                     |
| `@person`      | Assign it           | `@kim` (people you share with, by name or username)                                                  |

Four digits after `at` are a 24-hour time: `dec 9 at 1700` is 9 December at 17:00, this year, or
next year once that day has passed. Without `at`, four digits after a date are its year, so
`dec 9 2027` is 9 December 2027. The date chip shows the year whenever you type one or the date
falls in another year, so you can see what was read: `dec 9 2026` shows the year, and `dec 9 at 2026`
shows 9 December at 20:26.

Without `^list`, the task goes to the list you are in (or the Mess Drawer from a view).

Paste a picture or a file into the box (a screenshot, a copied picture, a picture from the phone's
keyboard in the Android app) and it waits beside the words, a small picture or file icon with a
count when there are more. The task you add next takes it, as a file attached; until then it
stays, even through an Enter with nothing typed. Its cross, or <kbd>Esc</kbd> with the box empty,
lets it go. Copied text pastes as text.

### In your language

When PeckList speaks Deutsch, Español or Français (Settings > Language), quick add reads that
language's words as well as English's, so `tomorrow 3pm` and `!high` still work.

| Write                | Deutsch                                         | Español                                              | Français                                            |
| -------------------- | ----------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| A date or time       | `morgen 15 Uhr`, `übermorgen`, `am Freitag`, `Montag bis Freitag` | `mañana a las 15:00`, `pasado mañana`, `el viernes`, `del lunes al viernes` | `demain 15h`, `après-demain`, `vendredi`, `du lundi au vendredi` |
| A due date           | `fällig am Freitag`, `bis Freitag`              | `vence el viernes`, `antes del viernes`              | `échéance vendredi`, `avant le vendredi`            |
| How it repeats       | `jeden Tag`, `alle 3 Tage`, `jeden zweiten Montag`, `jeden Werktag`, `jeden Mo und Do`, `alle 2 Wochen am Montag` | `cada día`, `cada 3 días`, `cada dos semanas`, `todos los días laborables`, `todos los martes y jueves` | `chaque jour`, `tous les 3 jours`, `toutes les deux semaines`, `tous les jours ouvrables`, `chaque mardi et jeudi` |
| Priority             | `!hoch`, `!mittel`, `!niedrig`, `!keine`        | `!alta`, `!media`, `!baja`, `!ninguna`               | `!haute`, `!moyenne`, `!basse`, `!aucune`           |
| A bare hour (as in English) | `3 Uhr` is 03:00; `15 Uhr` or `3 Uhr nachmittags` is 15:00 | `a las 3` is 03:00; `a las 15:00` or `a las 3 de la tarde` is 15:00 | `3h` is 03:00; `15h` or `3h de l'après-midi` is 15:00 |

An hour is read as written in every language, as `tomorrow at 3` is 03:00 in English: write the
afternoon as 15:00, or with its word (`nachmittags`, `de la tarde`, `de l'après-midi`). Tags, lists and people are names, so `#`,
`^` and `@` work the same in every language. Quick add through the task API reads the language
picked in Settings; with automatic, it reads English.

## Keyboard shortcuts

Press <kbd>?</kbd> anywhere for this list. Shortcuts are plain keys, never fire while you type, and
stay clear of the browser's own.

| Keys                                     | Does                                             |
| ---------------------------------------- | ------------------------------------------------ |
| <kbd>Q</kbd>                                    | Add a task                                       |
| <kbd>/</kbd>                                | Search                                           |
| <kbd>?</kbd>                             | Show the shortcuts                               |
| <kbd>G</kbd> then <kbd>T</kbd>                         | Go to Today                                      |
| <kbd>G</kbd> then <kbd>I</kbd>                         | Go to the Mess Drawer                            |
| <kbd>G</kbd> then <kbd>N</kbd>                         | Go to Upcoming                                   |
| <kbd>G</kbd> then <kbd>D</kbd>                         | Go to Due dates                                  |
| <kbd>G</kbd> then <kbd>A</kbd>                         | Go to All                                        |
| <kbd>G</kbd> then <kbd>C</kbd>                         | Go to Calendar                                   |
| <kbd>G</kbd> then <kbd>S</kbd>                         | Go to Settings                                   |
| <kbd>J</kbd> / <kbd>K</kbd>                            | Next / previous task                             |
| <kbd>E</kbd>                                    | Edit the title                                   |
| <kbd>Space</kbd>                                | Complete or reopen                               |
| <kbd>D</kbd>                                    | Duplicate the task                               |
| <kbd>Del</kbd>                               | Move to the trash                                |
| <kbd>Alt</kbd>+<kbd>Up</kbd> / <kbd>Alt</kbd>+<kbd>Down</kbd>    | Move the task up or down                         |
| <kbd>Alt</kbd>+<kbd>Right</kbd> / <kbd>Alt</kbd>+<kbd>Left</kbd> | Make it a subtask of the one above / take it out |

In the notes, with the cursor on a link, phone number or address, <kbd>Alt</kbd>+<kbd>Enter</kbd>
(or <kbd>Shift</kbd>+<kbd>F10</kbd>, or the menu key) offers its choices; <kbd>Esc</kbd> puts you back in
the text. In notes you can only read, <kbd>Tab</kbd> reaches each one and <kbd>Enter</kbd> offers its
choices, or opens a web link straight away.
