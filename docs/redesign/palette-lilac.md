# Kara palette: Lilac Daylight + Graphite

## (a) Lilac Daylight, light (theme 4, with a darker input)

```css
/* Theme 4: Lilac Daylight */
:root {
  --background: #f6f5fb;
  --foreground: #1c1930;
  --card: #ffffff;
  --card-foreground: #1c1930;
  --popover: #ffffff;
  --popover-foreground: #1c1930;
  --primary: #5a3fd6;
  --primary-foreground: #ffffff;
  --secondary: #ebe9f5;
  --secondary-foreground: #1c1930;
  --muted: #efedf7;
  --muted-foreground: #5d5876;
  --accent: #e8e4fb;
  --accent-foreground: #1c1930;
  --destructive: #c22a3c;
  --border: #dcd9e8;
  --input: #8a84b0;
  --ring: #5a3fd6;
  --success: #147a49;
  --radius: 0.625rem;
  color-scheme: light;
}
```

The light `--input` is `#8a84b0`, not theme 4's `#c5c1d9`: at 3.50:1 on the
white card it passes WCAG 1.4.11 on its own, so the old light exception is gone.

## (b) Graphite, dark (the in-page panel over a video, and any dark surface)

The old dark Lilac companion is replaced by Graphite, theme 2 from the theme
options: a near-neutral grey with a light primary fill and a dark label. A
violet fill on a near-black ground could not carry a button label at 4.5:1.

```css
/* Theme 2: Graphite */
.dark, :host {
  --background: #121314;
  --foreground: #ededee;
  --card: #1a1b1d;
  --card-foreground: #ededee;
  --popover: #1a1b1d;
  --popover-foreground: #ededee;
  --primary: #f1f1f2;
  --primary-foreground: #141516;
  --secondary: #25272a;
  --secondary-foreground: #ededee;
  --muted: #202224;
  --muted-foreground: #a3a4aa;
  --accent: #2a2c30;
  --accent-foreground: #ededee;
  --destructive: #ff7a7a;
  --border: #2e3034;
  --input: #3d4045;
  --ring: #c9cacf;
  --success: #4fd48f;
  --radius: 0.625rem;
  color-scheme: dark;
}
```

`theme.css` also repeats the same Graphite declarations under
`@media (prefers-color-scheme: dark) { :root { … } }`, so an ordinary page (the
popup and the website) follows the system setting without a class. `.dark` stays
for forcing it. Inside the panel's shadow root `:root` never matches, so `:host`
defaults to Graphite and the panel puts `.light` on its own root element when the
person's choice (or, with no choice, the system) is light; `:root, .light` is one
block, so there is no second copy of Lilac. The panel's build drops the
system-dark `:root` block, which is dead weight in a shadow root.

## Contrast (WCAG 2 relative luminance, computed from the hex values)

| Pair | Light | Ratio | Dark | Ratio | Needs |
|---|---|---|---|---|---|
| Body text on background | `#1c1930` / `#f6f5fb` | 15.74 | `#ededee` / `#121314` | 15.90 | 4.5 |
| Body text on card | `#1c1930` / `#ffffff` | 17.06 | `#ededee` / `#1a1b1d` | 14.73 | 4.5 |
| Muted text on background | `#5d5876` / `#f6f5fb` | 6.20 | `#a3a4aa` / `#121314` | 7.48 | 4.5 |
| Muted text on card | `#5d5876` / `#ffffff` | 6.72 | `#a3a4aa` / `#1a1b1d` | 6.93 | 4.5 |
| Muted text on muted | | | `#a3a4aa` / `#202224` | 6.42 | 4.5 |
| **Primary button label on its fill** | `#ffffff` / `#5a3fd6` | **6.74** | `#141516` / `#f1f1f2` | **16.20** | 4.5 |
| Primary vs background (thumb, ring) | `#5a3fd6` / `#f6f5fb` | 6.22 | `#f1f1f2` / `#121314` | 16.48 | 3 |
| Primary vs card | `#5a3fd6` / `#ffffff` | 6.74 | `#f1f1f2` / `#1a1b1d` | 15.27 | 3 |
| Text on secondary | `#1c1930` / `#ebe9f5` | 14.22 | `#ededee` / `#25272a` | 12.80 | 4.5 |
| Text on accent | | | `#ededee` / `#2a2c30` | 11.95 | 4.5 |
| Destructive on card | `#c22a3c` / `#ffffff` | 5.69 | `#ff7a7a` / `#1a1b1d` | 6.83 | 4.5 |
| Success on card | `#147a49` / `#ffffff` | 5.37 | `#4fd48f` / `#1a1b1d` | 9.15 | 3 |
| Input border vs card | `#8a84b0` / `#ffffff` | 3.50 | `#3d4045` / `#1a1b1d` | 1.66 | 3* |

\* The dark `--input` (1.66:1) is a documented exception, kept because it is
only a decorative field edge: the field's label and, on the panel's unselected M
and S switches, the letters carry the meaning. It is never the sole boundary a
person needs in order to find or understand a control. The light `--input` now
passes on its own at 3.50:1. `--border` (light `#dcd9e8`, 1.39:1 on card; dark
`#2e3034`, 1.30:1 on card) is decorative separation only, never the sole
boundary of a control.

Over a video the panel needs a solid `--card`/`--background`. Do not make it translucent: the ratios above assume an opaque ground, and a bright video frame behind a translucent panel would lower them.

---
