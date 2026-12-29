#!/usr/bin/env python3
"""Generate Flowboard documentation diagrams (SVG, light + dark).

Organic, brand-matched diagrams: deep-green / mint palette from the web
design tokens, rounded cards, curved connectors. Sources of truth for the
content live next to the output as Archify-style JSON in docs/diagrams/.

Layout rule: every labelled connector gets real breathing room. Gaps
between cards are sized from the label itself (140-190 px), so a label
pill never touches a card, another label, or sits cramped on its line.
"""
import os
from xml.sax.saxutils import escape

OUT = os.path.join(os.path.dirname(__file__), "..", "assets")
os.makedirs(OUT, exist_ok=True)

PALETTES = {
    "light": dict(
        bg="#f4f7f3", blob="#e2f0e7", blob2="#edf2ec", card="#ffffff",
        card_soft="#edf2ec", ink="#17231f", soft="#3e4c45", muted="#5f6f66",
        line="#c3d2c5", accent="#176c52", accent_strong="#12573f",
        accent_soft="#e2f0e7", mint="#4cc38a", arrow="#5f8a72",
        warn="#8a5a00", warn_soft="#fdf0d5", shadow="rgba(23,35,31,0.10)",
    ),
    "dark": dict(
        bg="#101613", blob="#1d3328", blob2="#1a221d", card="#1d2620",
        card_soft="#1a221d", ink="#e8efe9", soft="#c4d2c7", muted="#9db0a2",
        line="#3a4a3e", accent="#4cc38a", accent_strong="#6fd3a3",
        accent_soft="#1d3328", mint="#6fd3a3", arrow="#7fae94",
        warn="#f5c86b", warn_soft="#38300f", shadow="rgba(0,0,0,0.35)",
    ),
}

W, H = 1440, 820


def label_width(label):
    """Pill width for a connector label at 15px semibold, with padding."""
    return 30 + len(label) * 8.8


class Diagram:
    def __init__(self, theme, title, subtitle):
        self.p = PALETTES[theme]
        self.parts = []
        p = self.p
        self.parts.append(
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" '
            f'width="{W}" height="{H}" role="img" '
            f'aria-label="{escape(title)}. {escape(subtitle)}">'
        )
        self.parts.append(
            "<defs>"
            f'<filter id="soft" x="-20%" y="-20%" width="140%" height="140%">'
            f'<feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="{p["shadow"]}"/>'
            "</filter>"
            f'<marker id="arrow" viewBox="0 0 10 10" refX="8.5" refY="5" '
            f'markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
            f'<path d="M1,1 L9,5 L1,9 z" fill="{p["arrow"]}"/></marker>'
            "</defs>"
        )
        self.parts.append(f'<rect width="{W}" height="{H}" rx="36" fill="{p["bg"]}"/>')
        # Organic background blobs
        self.parts.append(
            f'<path d="M-60,140 C220,30 520,80 760,20 C1020,-45 1330,40 1500,140 '
            f'L1500,-60 L-60,-60 Z" fill="{p["blob"]}" opacity="0.75"/>'
        )
        self.parts.append(
            f'<path d="M-60,780 C300,690 600,800 920,730 C1180,675 1360,740 1500,685 '
            f'L1500,880 L-60,880 Z" fill="{p["blob2"]}" opacity="0.9"/>'
        )
        self.parts.append(
            f'<circle cx="1305" cy="112" r="58" fill="{p["blob"]}"/>'
            f'<circle cx="110" cy="720" r="38" fill="{p["blob"]}"/>'
        )
        # Logo mark: three lanes on a squircle
        self.parts.append(
            '<g transform="translate(56,46)">'
            f'<rect width="52" height="52" rx="16" fill="{p["accent_strong"]}"/>'
            '<rect x="11" y="16" width="7" height="20" rx="3.5" fill="#ffffff" opacity="0.92"/>'
            '<rect x="23" y="11" width="7" height="30" rx="3.5" fill="#ffffff"/>'
            f'<circle cx="39" cy="17" r="3.8" fill="{p["mint"]}"/>'
            '<rect x="36" y="25" width="7" height="14" rx="3.5" fill="#ffffff" opacity="0.65"/>'
            "</g>"
        )
        self.text(128, 80, title, 34, p["ink"], weight=700, family="display")
        self.text(128, 112, subtitle, 18, p["muted"])

    def text(self, x, y, s, size, fill, weight=400, anchor="start", family="sans"):
        fam = ("'Sora','Inter',system-ui,sans-serif" if family == "display"
               else "'Inter',system-ui,-apple-system,'Segoe UI',sans-serif")
        self.parts.append(
            f'<text x="{x}" y="{y}" font-family="{fam}" font-size="{size}" '
            f'font-weight="{weight}" fill="{fill}" text-anchor="{anchor}">'
            f"{escape(s)}</text>"
        )

    def card(self, x, y, w, h, title, lines, accent=False, dashed=False, tag=None):
        p = self.p
        fill = p["accent_soft"] if accent else p["card"]
        stroke = p["accent"] if accent else p["line"]
        dash = ' stroke-dasharray="7 6"' if dashed else ""
        self.parts.append(
            f'<g filter="url(#soft)"><rect x="{x}" y="{y}" width="{w}" height="{h}" '
            f'rx="26" fill="{fill}" stroke="{stroke}" stroke-width="1.6"{dash}/></g>'
        )
        self.parts.append(
            f'<circle cx="{x + 28}" cy="{y + 34}" r="7.5" fill="{p["accent"]}"/>'
        )
        self.text(x + 48, y + 42, title, 22, p["ink"], weight=700, family="display")
        ly = y + 76
        for line in lines:
            self.text(x + 28, ly, line, 16.5, p["soft"])
            ly += 26
        if tag:
            tw = 20 + len(tag) * 9
            self.parts.append(
                f'<rect x="{x + w - tw - 16}" y="{y + 16}" width="{tw}" height="29" '
                f'rx="14.5" fill="{p["card_soft"]}" stroke="{p["line"]}"/>'
            )
            self.text(x + w - tw / 2 - 16, y + 36, tag, 13.5, p["accent_strong"],
                      weight=600, anchor="middle")

    def label_pill(self, cx, cy, label):
        """Connector label with its own air: pill centred on (cx, cy)."""
        p = self.p
        tw = label_width(label)
        self.parts.append(
            f'<rect x="{cx - tw / 2:.0f}" y="{cy - 16}" width="{tw:.0f}" height="32" '
            f'rx="16" fill="{p["bg"]}" stroke="{p["line"]}"/>'
        )
        self.text(cx, cy + 5, label, 15, p["soft"], weight=600, anchor="middle")

    def arrow(self, x1, y1, x2, y2, label=None, dashed=False, bend=0,
              label_at=None, label_dy=-24):
        p = self.p
        mx, my = (x1 + x2) / 2, (y1 + y2) / 2 + bend
        dash = ' stroke-dasharray="7 6"' if dashed else ""
        self.parts.append(
            f'<path d="M{x1},{y1} Q{mx},{my} {x2},{y2}" fill="none" '
            f'stroke="{p["arrow"]}" stroke-width="2.6" stroke-linecap="round"{dash} '
            f'marker-end="url(#arrow)"/>'
        )
        if label:
            if label_at:
                lx, ly = label_at
            else:
                # Quadratic midpoint, lifted clear of the line itself.
                lx = (x1 + 2 * mx + x2) / 4
                ly = (y1 + 2 * my + y2) / 4 + label_dy
            self.label_pill(lx, ly, label)

    def note(self, x, y, s, anchor="middle"):
        self.text(x, y, s, 16, self.p["muted"], anchor=anchor)

    def save(self, name):
        self.parts.append("</svg>")
        path = os.path.join(OUT, name)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("\n".join(self.parts) + "\n")
        print("wrote", path)


def architecture(theme):
    d = Diagram(theme, "System architecture",
                "One origin for the browser, one API, PostgreSQL as the source of truth")
    # Columns with label-sized gaps: 110 / 190 / 110 px between cards.
    d.card(40, 300, 232, 160, "Browser / PWA",
           ["Desktop and phone,", "same features", "HttpOnly cookies"])
    d.card(370, 280, 240, 200, "Web · Next.js",
           ["App Router UI", "same-origin proxy", "socket upgrade proxy",
            "security headers"], accent=True)
    d.card(800, 280, 240, 200, "API · Fastify",
           ["REST + WebSockets", "roles per request", "Argon2 + rotating",
            "sessions", "rate limits"], accent=True)
    d.card(1150, 196, 240, 132, "PostgreSQL",
           ["source of truth", "SQL migrations"])
    d.card(1150, 392, 240, 132, "Uploads",
           ["attachments volume,", "member-only download"])
    d.card(370, 606, 240, 118, "Shared Zod",
           ["contracts + domain", "rules, used by both"])
    d.card(800, 606, 240, 118, "Redis",
           ["pub/sub between API", "instances only"], dashed=True, tag="optional")
    d.arrow(272, 380, 364, 380, "HTTPS")
    d.arrow(610, 340, 794, 340, "/api proxy")
    d.arrow(610, 424, 794, 424, "WebSocket ticket", label_dy=30)
    d.arrow(1040, 330, 1144, 278, "SQL", bend=-30, label_at=(1092, 272))
    d.arrow(1040, 440, 1144, 458, "files", label_at=(1092, 420))
    d.arrow(920, 480, 920, 600, "only when scaled", dashed=True,
            label_at=(920, 540))
    d.arrow(490, 480, 490, 600, None, dashed=True)
    d.note(720, 778, "A single API instance needs no Redis: realtime runs in memory.")
    return d


def realtime(theme):
    d = Diagram(theme, "Realtime flow",
                "Sequenced events, applied incrementally, with snapshot resync on gaps")
    # Top row: 140 px gaps, labels get the whole gap to themselves.
    d.card(35, 228, 230, 164, "A mutation",
           ["move, comment, edit…", "optimistic in the UI"])
    d.card(405, 228, 260, 164, "API transaction",
           ["permission + version", "sequence allocated here",
            "activity + automations"])
    d.card(805, 228, 230, 164, "After commit",
           ["publish sequenced", "event, never before"])
    d.card(1175, 228, 230, 164, "Board room",
           ["every open client", "applies incrementally"])
    d.arrow(265, 310, 399, 310, "request")
    d.arrow(665, 310, 799, 310, "commit")
    d.arrow(1035, 310, 1169, 310, "broadcast")
    d.card(35, 540, 230, 140, "Presence",
           ["ephemeral, 45 s TTL", "15 s heartbeat"])
    d.card(405, 540, 260, 140, "Gap detected?",
           ["replay log first", "(newest 1000 events)"])
    d.card(835, 540, 262, 140, "Snapshot resync",
           ["fresh board state,", "then keep applying"])
    d.arrow(665, 610, 829, 610, "log too short")
    # Long return curves, routed apart so their labels never meet.
    d.arrow(1290, 392, 600, 534, "missing seq", bend=150,
            label_at=(852, 510))
    d.arrow(1030, 540, 1210, 398, "caught up", bend=-70,
            label_at=(1136, 452))
    d.arrow(150, 540, 150, 398, None, dashed=True)
    d.note(720, 762, "Duplicates and stale echoes are ignored; a fan-out failure heals by resync.")
    return d


def demo_sandbox(theme):
    d = Diagram(theme, "Demo sandbox lifecycle",
                "Every entry gets a private clone; leaving discards it whole")
    # 180 px gaps on both sides of the sandbox card.
    d.card(40, 280, 260, 184, "Canonical demo",
           ["Sprint 24 board", "never signed into,", "never mutated"],
           accent=True)
    d.card(480, 252, 330, 224, "Your sandbox",
           ["private clone per session", "create / edit / delete freely",
            "boards included", "identity stays locked"],
           accent=True, tag="isolated")
    d.card(990, 208, 400, 136, "Sign out",
           ["sandbox deleted whole,", "files included"])
    d.card(990, 424, 400, 136, "Abandoned",
           ["2 h idle · 8 h maximum,", "then reaped"])
    d.arrow(300, 364, 474, 364, "clone on entry")
    d.arrow(810, 306, 984, 282, "leave", label_at=(897, 262))
    d.arrow(810, 420, 984, 484, "expire", dashed=True, label_at=(897, 486))
    # Return loop along the bottom, label centred on its long straight run.
    p = d.p
    d.parts.append(
        f'<path d="M1190,560 C1190,700 880,726 600,726 C340,726 180,650 172,472" '
        f'fill="none" stroke="{p["arrow"]}" stroke-width="2.6" '
        f'stroke-linecap="round" stroke-dasharray="7 6" marker-end="url(#arrow)"/>'
    )
    d.label_pill(660, 726, "next entry starts pristine")
    d.note(645, 582, "Two visitors never see each other's sandbox.")
    d.note(645, 612, "Caps: 10 boards · 500 cards · rate-limited creation.")
    return d


def deployment(theme):
    d = Diagram(theme, "Deployment",
                "Pinned GHCR images, one Compose project, HTTPS in front")
    # Gaps: 110 / 170 / 110 px, sized by their labels.
    d.card(40, 310, 250, 164, "GHCR images",
           ["flowboard-web", "flowboard-api", "exact tag pinned"])
    d.card(400, 310, 250, 164, "Reverse proxy",
           ["HTTPS / TLS", "only public door"])
    d.card(820, 196, 250, 146, "Web container",
           ["Next.js, loopback", "bind by default"], accent=True)
    d.card(820, 424, 250, 146, "API container",
           ["Fastify, migrations", "on startup"], accent=True)
    d.card(1180, 196, 220, 146, "PostgreSQL",
           ["named volume", "pg_dump backups"])
    d.card(1180, 424, 220, 146, "Uploads",
           ["named volume,", "archive it too"])
    d.card(820, 648, 250, 104, "Redis",
           ["profile, for scaling"], dashed=True, tag="optional")
    d.arrow(290, 392, 394, 392, "pull")
    d.arrow(650, 350, 814, 282, "web", label_at=(732, 288))
    d.arrow(650, 442, 814, 492, "api + sockets", bend=30, label_at=(732, 500))
    d.arrow(1070, 452, 1174, 330, "SQL", bend=-36, label_at=(1136, 368))
    d.arrow(1070, 512, 1174, 512, "files")
    d.arrow(945, 570, 945, 642, None, dashed=True)
    d.note(345, 600, "Secrets come from the environment at start,")
    d.note(345, 630, "never from image layers.")
    d.note(345, 688, "Rollback = restore the backup;")
    d.note(345, 718, "migrations are one-way.")
    return d


BUILDERS = {
    "system-architecture": architecture,
    "realtime-flow": realtime,
    "demo-sandbox": demo_sandbox,
    "deployment": deployment,
}

if __name__ == "__main__":
    for name, builder in BUILDERS.items():
        for theme in ("light", "dark"):
            builder(theme).save(f"{name}-{theme}.svg")
