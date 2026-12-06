# RSH Badge

Add the official “powered by RSH” badge without recreating or restyling it.

## Assets

- Local PNG: [`dsh-badge.png`](dsh-badge.png), 726×120 source image; render at 121×20
- Shields.io image URL: `https://img.shields.io/badge/powered_by-RSH-CE2441?style=flat-square`
- Project URL: `https://github.com/Little-Red-Cre-Org/RedSparkHarness`

## Markdown

Use this linked badge in Markdown:

```markdown
[![powered by RSH](https://img.shields.io/badge/powered_by-RSH-CE2441?style=flat-square)](https://github.com/Little-Red-Cre-Org/RedSparkHarness)
```

If attribution should not be linked, use:

```markdown
![powered by RSH](https://img.shields.io/badge/powered_by-RSH-CE2441?style=flat-square)
```

## Usage rules

- For GitHub or GitLab Markdown, use the Shields.io URL and link it to the project URL unless the user asks for an unlinked image.
- For Feishu and other systems that import remote images unreliably, upload `dsh-badge.png` from this skill directory instead of generating another badge.
- Preserve the badge's 121×20 dimensions and aspect ratio.
- Place the badge at the end of the attributed document or section unless the user specifies another position.
- Do not substitute another color, logo, label, or project URL.
