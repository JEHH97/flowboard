#!/usr/bin/env python3
"""Generate Flowboard documentation diagrams (SVG, light + dark).

Organic, brand-matched diagrams: deep-green / mint palette from the web
design tokens, rounded cards, curved connectors. Sources of truth for the
content live next to the output as Archify-style JSON in docs/diagrams/.
"""
import json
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

W, H = 1200, 680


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
            f'<path d="M-60,120 C180,20 420,60 620,10 C860,-50 1120,30 1260,120 '
            f'L1260,-60 L-60,-60 Z" fill="{p["blob"]}" opacity="0.75"/>'
        )
        self.parts.append(
            f'<path d="M-60,640 C240,560 480,660 760,600 C980,555 1140,610 1260,560 '
            f'L1260,740 L-60,740 Z" fill="{p["blob2"]}" opacity="0.9"/>'
        )
        self.parts.append(
            f'<circle cx="1085" cy="96" r="52" fill="{p["blob"]}"/>'
            f'<circle cx="96" cy="590" r="34" fill="{p["blob"]}"/>'
        )
        # Logo mark: three lanes on a squircle
        self.parts.append(
            '<g transform="translate(56,44)">'
            f'<rect width="46" height="46" rx="14" fill="{p["accent_strong"]}"/>'
            '<rect x="10" y="14" width="6" height="18" rx="3" fill="#ffffff" opacity="0.92"/>'
            '<rect x="20" y="10" width="6" height="26" rx="3" fill="#ffffff"/>'
            f'<circle cx="34" cy="15" r="3.4" fill="{p["mint"]}"/>'
            '<rect x="31" y="22" width="6" height="12" rx="3" fill="#ffffff" opacity="0.65"/>'
            "</g>"
        )
        self.text(118, 72, title, 30, p["ink"], weight=700, family="display")
        self.text(118, 100, subtitle, 16.5, p["muted"])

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
            f'rx="24" fill="{fill}" stroke="{stroke}" stroke-width="1.6"{dash}/></g>'
        )
        self.parts.append(
            f'<circle cx="{x + 26}" cy="{y + 30}" r="7" fill="{p["accent"]}"/>'
        )
        self.text(x + 44, y + 38, title, 20, p["ink"], weight=700, family="display")
        ly = y + 66
        for line in lines:
            self.text(x + 26, ly, line, 15, p["soft"])
            ly += 23
        if tag:
            tw = 16 + len(tag) * 8.2
            self.parts.append(
                f'<rect x="{x + w - tw - 14}" y="{y + 14}" width="{tw}" height="26" '
                f'rx="13" fill="{p["card_soft"]}" stroke="{p["line"]}"/>'
            )
            self.text(x + w - tw / 2 - 14, y + 32, tag, 12.5, p["accent_strong"],
                      weight=600, anchor="middle")

    def arrow(self, x1, y1, x2, y2, label=None, dashed=False, bend=0, label_dy=-12):
        p = self.p
        mx, my = (x1 + x2) / 2, (y1 + y2) / 2 + bend
        dash = ' stroke-dasharray="7 6"' if dashed else ""
        self.parts.append(
            f'<path d="M{x1},{y1} Q{mx},{my} {x2},{y2}" fill="none" '
            f'stroke="{p["arrow"]}" stroke-width="2.4" stroke-linecap="round"{dash} '
            f'marker-end="url(#arrow)"/>'
        )
        if label:
            # label sits on the quadratic midpoint
            lx, ly = (x1 + 2 * mx + x2) / 4, (y1 + 2 * my + y2) / 4 + label_dy
            tw = 18 + len(label) * 7.6
            self.parts.append(
                f'<rect x="{lx - tw / 2}" y="{ly - 17}" width="{tw}" height="25" '
                f'rx="12.5" fill="{p["bg"]}" stroke="{p["line"]}"/>'
            )
            self.text(lx, ly, label, 13, p["soft"], weight=600, anchor="middle")

    def note(self, x, y, s, anchor="middle"):
        self.text(x, y, s, 14.5, self.p["muted"], anchor=anchor)

    def save(self, name):
        self.parts.append("</svg>")
        path = os.path.join(OUT, name)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("\n".join(self.parts) + "\n")
        print("wrote", path)


def architecture(theme):
    d = Diagram(theme, "System architecture",
                "One origin for the browser, one API, PostgreSQL as the source of truth")
    d.card(48, 252, 224, 132, "Browser / PWA",
           ["Desktop and phone,", "same features", "HttpOnly cookies"])
    d.card(356, 232, 238, 172, "Web · Next.js",
           ["App Router UI", "same-origin /api proxy", "socket upgrade proxy",
            "security headers"], accent=True)
    d.card(684, 232, 238, 172, "API · Fastify",
           ["REST + WebSockets", "roles checked per request",
            "Argon2 + rotating sessions", "rate limits"], accent=True)
    d.card(962, 168, 196, 116, "PostgreSQL",
           ["source of truth", "SQL migrations"])
    d.card(962, 330, 196, 116, "Uploads",
           ["attachments volume,", "member-only download"])
    d.card(684, 478, 238, 108, "Redis",
           ["pub/sub between API", "instances only"], dashed=True, tag="optional")
    d.card(356, 478, 238, 108, "Shared Zod",
           ["contracts + domain", "rules, used by both"])
    d.arrow(272, 318, 350, 318, "HTTPS")
    d.arrow(594, 292, 678, 292, "/api proxy")
    d.arrow(594, 356, 678, 356, "WebSocket ticket", label_dy=26)
    d.arrow(922, 272, 956, 240, "SQL", bend=-26)
    d.arrow(922, 372, 956, 392, "files", bend=18)
    d.arrow(803, 404, 803, 472, "only when scaled", dashed=True, label_dy=4)
    d.arrow(475, 404, 475, 472, None, dashed=True)
    d.arrow(720, 478, 560, 478, None, dashed=True)
    d.note(600, 640, "A single API instance needs no Redis: realtime runs in memory.")
    return d


def realtime(theme):
    d = Diagram(theme, "Realtime flow",
                "Sequenced events, applied incrementally, with snapshot resync on gaps")
    d.card(56, 210, 216, 140, "A mutation",
           ["move, comment, edit…", "optimistic in the UI"])
    d.card(352, 210, 248, 140, "API transaction",
           ["permission + version check", "sequence allocated here",
            "activity + automations"])
    d.card(680, 210, 216, 140, "After commit",
           ["publish sequenced", "event, never before"])
    d.card(936, 210, 216, 140, "Board room",
           ["every open client", "applies incrementally"])
    d.arrow(272, 280, 346, 280, "request")
    d.arrow(600, 280, 674, 280, "commit")
    d.arrow(896, 280, 930, 280, "broadcast")
    d.card(352, 448, 248, 122, "Gap detected?",
           ["replay log first", "(newest 1000 events)"])
    d.card(680, 448, 216, 122, "Snapshot resync",
           ["fresh board state,", "then keep applying"])
    d.card(56, 448, 216, 122, "Presence",
           ["ephemeral, 45 s TTL", "15 s heartbeat"])
    d.arrow(1044, 350, 560, 442, "missing seq", bend=90)
    d.arrow(600, 509, 674, 509, "log too short")
    d.arrow(788, 448, 990, 356, "caught up", bend=-60)
    d.arrow(164, 448, 164, 356, None, dashed=True)
    d.note(600, 640, "Duplicates and stale echoes are ignored; a fan-out failure heals by resync.")
    return d


def demo_sandbox(theme):
    d = Diagram(theme, "Demo sandbox lifecycle",
                "Every entry gets a private clone; leaving discards it whole")
    d.card(56, 226, 238, 156, "Canonical demo",
           ["Sprint 24 board", "never signed into,", "never mutated"], accent=True)
    d.card(410, 206, 300, 196, "Your sandbox",
           ["private clone per session", "create / edit / delete freely",
            "boards included", "identity stays locked"],
           accent=True, tag="isolated")
    d.card(826, 176, 300, 116, "Sign out",
           ["sandbox deleted whole,", "files included"])
    d.card(826, 340, 300, 116, "Abandoned",
           ["2 h idle · 8 h maximum,", "then reaped"])
    d.arrow(294, 304, 404, 304, "clone on entry")
    d.arrow(710, 264, 820, 234, "leave")
    d.arrow(710, 356, 820, 398, "expire", dashed=True)
    # Return loop along the bottom
    p = d.p
    d.parts.append(
        f'<path d="M976,456 C976,590 700,612 420,612 C240,612 150,540 150,392" '
        f'fill="none" stroke="{p["arrow"]}" stroke-width="2.4" '
        f'stroke-linecap="round" stroke-dasharray="7 6" marker-end="url(#arrow)"/>'
    )
    tw = 18 + len("next entry starts pristine") * 7.6
    d.parts.append(
        f'<rect x="{560 - tw / 2}" y="596" width="{tw}" height="25" rx="12.5" '
        f'fill="{p["bg"]}" stroke="{p["line"]}"/>'
    )
    d.text(560, 613, "next entry starts pristine", 13, p["soft"],
           weight=600, anchor="middle")
    d.note(560, 478, "Two visitors never see each other's sandbox.")
    d.note(560, 504, "Caps: 10 boards · 500 cards · rate-limited creation.")
    return d


def deployment(theme):
    d = Diagram(theme, "Deployment",
                "Pinned GHCR images, one Compose project, HTTPS in front")
    d.card(56, 232, 228, 150, "GHCR images",
           ["flowboard-web", "flowboard-api", "exact release tag pinned"])
    d.card(372, 232, 228, 150, "Reverse proxy",
           ["HTTPS / TLS", "only public door"])
    d.card(688, 168, 220, 122, "Web container",
           ["Next.js, loopback", "bind by default"], accent=True)
    d.card(688, 340, 220, 122, "API container",
           ["Fastify, migrations", "on startup"], accent=True)
    d.card(962, 168, 196, 122, "PostgreSQL",
           ["named volume", "back up with pg_dump"])
    d.card(962, 340, 196, 122, "Uploads",
           ["named volume,", "archive it too"])
    d.card(688, 514, 220, 96, "Redis",
           ["profile, for scaling"], dashed=True, tag="optional")
    d.arrow(284, 307, 366, 307, "pull")
    d.arrow(600, 282, 682, 240, "web")
    d.arrow(600, 340, 682, 386, "api + sockets", bend=26)
    d.arrow(908, 400, 956, 262, "SQL", bend=-40)
    d.arrow(908, 422, 956, 410, "files")
    d.arrow(798, 462, 798, 508, None, dashed=True)
    d.note(330, 470, "Secrets come from the environment at start,")
    d.note(330, 496, "never from image layers.")
    d.note(330, 548, "Rollback = restore the backup;")
    d.note(330, 574, "migrations are one-way.")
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
