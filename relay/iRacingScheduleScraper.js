const { PDFParse } = require("pdf-parse");

const SCHEDULE_URL = "https://members-assets.iracing.com/public/schedulepdf/SeasonSchedule.pdf";
const USER_AGENT = "iracing-logbook/1.0";

// Exact heading lines in the PDF, and the value stored in series_schedule.category.
// Only these count: "SRX" on its own line, for example, is a car name, not a heading.
const CATEGORIES = {
    "OVAL": "oval",
    "SPORTS CAR": "sports_car",
    "FORMULA CAR": "formula",
    "DIRT OVAL": "dirt_oval",
    "DIRT ROAD": "dirt_road",
    "UNRANKED": "unranked",
};

// Fallback only: titles normally come from the table of contents (see readContents)
const TITLE_PATTERN = /\b\d{4}\s*-?\s*Season\b/;
const CONTENTS_LINE_PATTERN = /(?:\s\.){3,}/; // "Mini Stock Rookie Series - 2027 Season 1 . . . . . 5"
const CLASS_HEADING_PATTERN = /^[A-Z] Class Series \(/;
const WEEK_PATTERN = /^Week (\d+) \((\d{4}-\d{2}-\d{2})\) (.+)$/;
const PAGE_MARKER_PATTERN = /^-- \d+ of \d+ --$/;

// ---------- Fetching ----------

async function fetchScheduleText() {
    const response = await fetch(SCHEDULE_URL, { headers: { "User-Agent": USER_AGENT } });
    if (!response.ok) {
        throw new Error(`Schedule PDF request failed: ${response.status} ${response.statusText}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());

    const parser = new PDFParse({ data: buffer });
    try {
        const result = await parser.getText();
        return result.text;
    } finally {
        await parser.destroy?.();
    }
}

async function fetchScheduleEvents() {
    return parseSchedule(await fetchScheduleText());
}

// ---------- Parsing: lines, sections, series, weeks ----------

// pdf-parse puts "-- N of M --" at every page break, right after a line holding
// just the page number. Drop both, plus blank lines, and trim everything.
function cleanLines(text) {
    const lines = [];
    for (const rawLine of text.split("\n")) {
        const line = rawLine.trim();
        if (!line) continue;
        if (PAGE_MARKER_PATTERN.test(line)) {
            if (/^\d+$/.test(lines[lines.length - 1] ?? "")) lines.pop();
            continue;
        }
        lines.push(line);
    }
    return lines;
}

// Each category runs from its heading to the next heading (or the end of the text).
function splitSections(lines) {
    const headings = Object.keys(CATEGORIES)
        .map((heading) => ({ heading, index: lines.indexOf(heading) }))
        .filter(({ index }) => index !== -1)
        .sort((a, b) => a.index - b.index);

    return headings.map(({ heading, index }, i) => ({
        category: CATEGORIES[heading],
        lines: lines.slice(index + 1, headings[i + 1]?.index),
    }));
}

// The table of contents before the first heading lists every series title, each followed
// by dot leaders and a page number. Not every title says "Season" (for example "2026 iRacing
// Chili Bowl Nationals Presented by SimpleTire"), so this is the reliable list.
function readContents(lines) {
    const firstHeading = Math.min(
        ...Object.keys(CATEGORIES).map((h) => lines.indexOf(h)).filter((i) => i !== -1)
    );
    const titles = new Set();
    for (const line of lines.slice(0, firstHeading)) {
        if (!CONTENTS_LINE_PATTERN.test(line)) continue;
        const title = line.replace(/(?:\s\.)+\s*\d*\s*$/, "").trim();
        if (title && !CATEGORIES[title] && !CLASS_HEADING_PATTERN.test(title)) titles.add(title);
    }
    return titles;
}

// Each series runs from its title line to the next title. Class subheadings such as
// "C Class Series (OVAL)" sit just before a title, so they're removed first.
function splitSeriesBlocks(sectionLines, titles) {
    const isTitle = titles.size > 0
        ? (line) => titles.has(line)
        : (line) => TITLE_PATTERN.test(line);

    const lines = sectionLines.filter((line) => !CLASS_HEADING_PATTERN.test(line));
    const titleIndexes = [];
    lines.forEach((line, i) => {
        if (isTitle(line)) titleIndexes.push(i);
    });
    return titleIndexes.map((start, i) => lines.slice(start, titleIndexes[i + 1]));
}

// Titles come in several shapes, for example:
//   "Mini Stock Rookie Series - 2027 Season 1"
//   "ARCA Menards Series - 2027 Season 1 - Fixed"
//   "CARS Tour Late Model Stocks - Fixed - 2027 Season 1"
//   "2026 Season 4 - 13th Week - Street Stock Challenge"
// Fixed and open versions are separate series, so "Fixed" is kept, always as " - Fixed".
function parseSeriesName(title) {
    let name = title
        .replace(/\b\d{4}\s*-?\s*Season(?: \d+)?\b/, " ")
        .replace(/\b13th(?: Week)?\b/, " ");

    const fixed = /\bFixed\b/i.test(name);
    name = name.replace(/\bFixed\b/gi, " ");

    name = name
        .replace(/\s*-\s*(?:-\s*)+/g, " - ") // collapse dashes left behind by the removals
        .replace(/\s+/g, " ")
        .replace(/^[\s-]+|[\s-]+$/g, "");

    return fixed ? `${name} - Fixed` : name;
}

function joinWrappedLines(lines) {
    return lines.reduce((text, line) => {
        if (text.endsWith("-")) return text + line;
        return text ? `${text} ${line}` : line;
    }, "");
}

function parseCarClasses(carLines) {
    return joinWrappedLines(carLines)
        .split(",")
        .map((car) => car.trim())
        .filter(Boolean);
}

// The cadence is everything between the ratings line ("Rookie (1.0) --> Pro/WC (4.0)")
// and "Min entries for official". It doesn't always start with "Races".
function extractCadenceText(block, ratingsIndex) {
    const parts = [];
    for (let i = ratingsIndex + 1; i < block.length; i++) {
        if (/^Min entries/.test(block[i]) || WEEK_PATTERN.test(block[i])) break;
        parts.push(block[i]);
    }
    return parts.join(" ").trim() || null;
}

function parseWeeks(block) {
    const weekIndexes = [];
    block.forEach((line, i) => {
        if (WEEK_PATTERN.test(line)) weekIndexes.push(i);
    });

    return weekIndexes.map((start, i) => {
        const weekLines = block.slice(start, weekIndexes[i + 1]);
        const [, week, weekStart, trackStart] = weekLines[0].match(WEEK_PATTERN);

        // A long track name wraps onto the next line. The line after the track always
        // starts with "(", the in-game date and time, so anything else is a continuation.
        let track = trackStart;
        if (weekLines[1] !== undefined && !weekLines[1].startsWith("(")) {
            track += ` ${weekLines[1]}`;
        }

        // Lengths are "15 laps" or "45 mins", sometimes with the number on the line
        // before "mins". Joining the lines covers both. The \d+ matters: the PDF also
        // says things like "Cautions laps do not count". Heat racing lists
        // "H:8L C:10L F:50L" (heat, consolation, feature), and the feature is the race.
        // Timed heats use M instead: "H:12M F:25M".
        const text = weekLines.join(" ");
        const laps = text.match(/\b(\d+)\s+laps\b/) ?? text.match(/\bF:(\d+)L\b/);
        const mins = text.match(/\b(\d+)\s+mins\b/) ?? text.match(/\bF:(\d+)M\b/);

        return {
            week: Number(week),
            weekStart,
            track: track.trim(),
            lengthLaps: laps ? Number(laps[1]) : null,
            lengthMinutes: mins ? Number(mins[1]) : null,
        };
    });
}

function parseSeriesBlock(block, category) {
    const ratingsIndex = block.findIndex((line) => line.includes("-->"));
    if (ratingsIndex === -1) return null; // a stray "Season" line, not a real series

    const cadenceText = extractCadenceText(block, ratingsIndex);
    const cadence = parseCadence(cadenceText);

    const events = parseWeeks(block).map((event) => ({
        ...event,
        startTimes: cadence.fixedDays ? buildStartTimes(event.weekStart, cadence.fixedDays) : null,
    }));

    return {
        name: parseSeriesName(block[0]),
        category,
        source: "schedule_pdf",
        carClasses: parseCarClasses(block.slice(1, ratingsIndex)),
        cadenceText,
        intervalMinutes: cadence.intervalMinutes,
        offsetsMinutes: cadence.offsetsMinutes,
        biweekly: cadence.biweekly,
        events,
    };
}

function parseSchedule(text) {
    const lines = cleanLines(text);
    const titles = readContents(lines);
    const results = [];
    for (const section of splitSections(lines)) {
        for (const block of splitSeriesBlocks(section.lines, titles)) {
            const series = parseSeriesBlock(block, section.category);
            if (series) results.push(series);
        }
    }
    return results;
}

// ---------- Cadence ----------
//
// Interval series come back as { intervalMinutes, offsetsMinutes }. Offsets count from
// 00:00 GMT and are always smaller than the interval, so a race starts whenever
// (minutes since midnight GMT) % intervalMinutes is one of the offsets. For example:
//   "every 30 minutes at :15 and :45"  -> 30,  [15]
//   "every hour at :45 past"           -> 60,  [45]
//   "every 2 hours on the hour"        -> 120, [0]   (assumes even hours: check in-game)
//   "every odd 2 hours on the hour"    -> 120, [60]
// Fixed-day series come back as { fixedDays: [{ day, times }] }, times in GMT.
// Anything else comes back with everything null, so only cadence_text is stored.

const EMPTY_CADENCE = { intervalMinutes: null, offsetsMinutes: null, fixedDays: null, biweekly: false };

function parseCadence(cadenceText) {
    if (!cadenceText) return EMPTY_CADENCE;

    let text = cadenceText.toLowerCase();
    // "Races ... | Qualifying every hour at :30": only the race part matters
    text = text.split("|")[0];
    // "Open Qualifier every hour at :15 after - Race every hour at :45 after"
    // "Qual ever 5 minutes and races every half hour"
    const raceAt = text.search(/\braces? (?:every|at)\b/);
    if (text.includes("qualif") && raceAt > 0) text = text.slice(raceAt);

    // Dated one-offs ("Race at 2 and 15 GMT Dec 15th - 19th") aren't weekly patterns
    if (/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}(?:st|nd|rd|th)\b/.test(text)) {
        return EMPTY_CADENCE;
    }

    if (text.includes("gmt")) return parseFixedDays(text);
    return parseInterval(text);
}

function parseInterval(text) {
    let interval = null;
    const minutesMatch = text.match(/every (\d+|thirty|fifteen) minutes/);
    const hoursMatch = text.match(/every (?:even |odd )?(\d+) hours/);
    if (minutesMatch) {
        interval = { thirty: 30, fifteen: 15 }[minutesMatch[1]] ?? Number(minutesMatch[1]);
    } else if (/\bevery half hour\b/.test(text)) {
        interval = 30;
    } else if (hoursMatch) {
        interval = Number(hoursMatch[1]) * 60;
    } else if (/\bhourly\b|\bevery hour\b|^races at :\d{2}\b/.test(text)) {
        interval = 60; // "Races at :15 and :45" has no "every", but means hourly
    }
    if (!interval) return EMPTY_CADENCE;

    const offsets = new Set();
    for (const m of text.matchAll(/:(\d{1,2})\b/g)) offsets.add(Number(m[1]));          // ":15", ":45"
    for (const m of text.matchAll(/(?:&|and) (\d{1,2})\b(?! hours)/g)) offsets.add(Number(m[1])); // ":00 & 30"
    for (const m of text.matchAll(/(?<![:\d])(\d{1,2}) past\b/g)) offsets.add(Number(m[1])); // "45 past every 2 hours"
    if (/\bhalf past\b/.test(text)) offsets.add(30);
    if (/\bon the hour\b|\btop of the hour\b|\bon the 00\b/.test(text)) offsets.add(0);
    if (offsets.size === 0) offsets.add(0); // "every 30 minutes" with no offset given

    // "every odd 2 hours" starts at 01:00 GMT rather than 00:00
    const shift = /\bodd\b/.test(text) ? 60 : 0;

    const offsetsMinutes = [...new Set([...offsets].map((o) => (o + shift) % interval))].sort((a, b) => a - b);
    return { intervalMinutes: interval, offsetsMinutes, fixedDays: null, biweekly: false };
}

const DAY_NUMBERS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_PATTERN = /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/;

// Handles both word orders seen in the PDF:
//   days first:  "Thursday 2 and 19 GMT, Sat 2 GMT, and Sun 15 GMT"
//                "Thur & Sat at 10, 19 GMT & Fri & Sun at 1,4 GMT"
//   times first: "21 GMT Wed, 2 GMT Fri, 10 and 17 GMT Sat, 2 GMT Mon"
// The text becomes a list of day and time tokens. Consecutive tokens of the same kind
// form a run, and runs pair up in order: days with the times after them, or times with
// the days after them, depending on which kind comes first.
function parseFixedDays(text) {
    const tokens = [];
    for (const word of text.replace(/[,&]/g, " ").split(/\s+/)) {
        if (DAY_PATTERN.test(word)) {
            tokens.push({ kind: "day", value: DAY_NUMBERS[word.slice(0, 3)] });
        } else if (/^\d{1,2}(?::\d{2})?$/.test(word)) {
            const [h, m] = word.split(":").map(Number);
            if (h < 24 && (m ?? 0) < 60) tokens.push({ kind: "time", value: { hours: h, minutes: m ?? 0 } });
        }
    }

    const runs = [];
    for (const token of tokens) {
        const last = runs[runs.length - 1];
        if (last && last.kind === token.kind) last.values.push(token.value);
        else runs.push({ kind: token.kind, values: [token.value] });
    }
    if (runs.length < 2) return EMPTY_CADENCE;

    const daysFirst = runs[0].kind === "day";
    const fixedDays = [];
    for (let i = 0; i + 1 < runs.length; i += 2) {
        const days = daysFirst ? runs[i] : runs[i + 1];
        const times = daysFirst ? runs[i + 1] : runs[i];
        if (days.kind !== "day" || times.kind !== "time") return EMPTY_CADENCE;
        for (const day of days.values) fixedDays.push({ day, times: times.values });
    }
    if (fixedDays.length === 0) return EMPTY_CADENCE;

    return {
        intervalMinutes: null,
        offsetsMinutes: null,
        fixedDays,
        biweekly: /\bevery other\b/.test(text),
    };
}

// A race week starts on its listed date (a Tuesday) and runs for seven days, so each
// fixed day is the next one on or after weekStart.
function buildStartTimes(weekStart, fixedDays) {
    const startTimes = [];
    for (const { day, times } of fixedDays) {
        const date = new Date(`${weekStart}T00:00:00Z`);
        date.setUTCDate(date.getUTCDate() + ((day - date.getUTCDay() + 7) % 7));
        for (const { hours, minutes } of times) {
            const start = new Date(date);
            start.setUTCHours(hours, minutes, 0, 0);
            startTimes.push(start.toISOString());
        }
    }
    return startTimes.sort();
}

module.exports = { fetchScheduleEvents, fetchScheduleText, parseSchedule, parseCadence, parseSeriesName };
