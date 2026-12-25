use super::models::{AlertData, BossId, DiscordLocale, Region};

pub(super) const MAX_REMINDERS: usize = 256;
const MAX_TITLE_CHARS: usize = 100;

pub(super) struct AlertMessage(String);

impl AlertMessage {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

pub(super) fn format_test(locale: DiscordLocale) -> AlertMessage {
    AlertMessage(
        match locale {
            DiscordLocale::En => "BDO Life Companion · This is a test notification.",
            DiscordLocale::Es => "BDO Life Companion · Este es un aviso de prueba.",
        }
        .into(),
    )
}

pub(super) fn format_alert(
    locale: DiscordLocale,
    data: &AlertData,
    now_ms: u64,
    include_title: bool,
) -> AlertMessage {
    use DiscordLocale::{En, Es};

    let message = match data {
        AlertData::Boss {
            region,
            boss_ids,
            spawn_ms,
        } => boss_warning(
            locale,
            *region,
            boss_ids,
            spawn_ms.get().saturating_sub(now_ms),
        ),
        AlertData::Reminder { title, .. } => {
            if let Some(title) = title
                .as_deref()
                .filter(|_| include_title)
                .and_then(safe_title)
            {
                match locale {
                    En => format!("Reminder — {title}"),
                    Es => format!("Recordatorio — {title}"),
                }
            } else {
                reminder_count(locale, 1)
            }
        }
        AlertData::ReminderBatch { items } => reminder_count(locale, items.len()),
        AlertData::Timer { .. } => match locale {
            En => "Your Grinding / Hunting timer has finished.".into(),
            Es => "Ha terminado el temporizador de Farmeo / Caza.".into(),
        },
    };
    AlertMessage(message)
}

fn reminder_count(locale: DiscordLocale, count: usize) -> String {
    use DiscordLocale::{En, Es};
    if count == 1 {
        return match locale {
            En => "You have a Scratchpad reminder.".into(),
            Es => "Tienes un recordatorio en el bloc de notas.".into(),
        };
    }
    let count = if count >= MAX_REMINDERS {
        format!("{MAX_REMINDERS}+")
    } else {
        count.to_string()
    };
    match locale {
        En => format!("You have {count} Scratchpad reminders."),
        Es => format!("Tienes {count} recordatorios en el bloc de notas."),
    }
}

fn boss_warning(
    locale: DiscordLocale,
    region: Region,
    ids: &[BossId],
    remaining_ms: u64,
) -> String {
    use DiscordLocale::{En, Es};
    let minutes = remaining_ms.div_ceil(60_000);
    let region = match region {
        Region::Eu => "EU",
        Region::Na => "NA",
        Region::Sea => "SEA",
        Region::Sa => "SA",
        Region::Mena => "MENA",
    };
    let mut names = Vec::new();
    for &id in ids {
        let Some(name) = boss_name(id) else {
            names.clear();
            break;
        };
        if !names.contains(&name) {
            names.push(name);
        }
    }
    if names.is_empty() {
        return match locale {
            En => format!("{region} · A world boss spawns in {minutes} min."),
            Es => format!("{region} · Un jefe de mundo aparece en {minutes} min."),
        };
    }
    let verb = match (locale, names.len() == 1) {
        (En, true) => "spawns in",
        (En, false) => "spawn in",
        (Es, true) => "aparece en",
        (Es, false) => "aparecen en",
    };
    format!("{region} · {} {verb} {minutes} min.", names.join(", "))
}

pub(super) fn boss_name(id: BossId) -> Option<&'static str> {
    use BossId::*;
    Some(match id {
        Garmoth => "Garmoth",
        Bulgasal => "Bulgasal",
        Sangoon => "Sangoon",
        Karanda => "Karanda",
        Kutum => "Kutum",
        Kzarka => "Kzarka",
        Nouver => "Nouver",
        PigKing => "Golden Pig King",
        Uturi => "Uturi",
        Offin => "Offin",
        Quint => "Quint",
        Muraka => "Muraka",
        RawrRawr => "Rawr-Rawr",
        Vell => "Vell",
        Unknown => return None,
    })
}

fn safe_title(title: &str) -> Option<String> {
    // Collapse whitespace while taking the prefix, without copying an entire pasted note.
    let mut space = true;
    let title: String = title.chars().filter_map(|ch| {
        if ch.is_whitespace() {
            return (!std::mem::replace(&mut space, true)).then_some(' ');
        }
        if ch.is_control() || matches!(ch, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}') {
            return None;
        }
        space = false;
        Some(ch)
    }).take(MAX_TITLE_CHARS).collect();
    let title = title.trim_end();
    // Use the generic reminder when a title looks like a path or a link.
    let has_path = title.contains('\\')
        || title.contains(":/")
        || title
            .split_whitespace()
            .any(|word| word.starts_with('/') || word.starts_with("~/"));
    let has_domain = title
        .chars()
        .zip(title.chars().skip(1))
        .zip(title.chars().skip(2))
        .any(|((left, dot), right)| {
            left.is_alphanumeric()
                && matches!(dot, '.' | '。' | '．' | '｡')
                && right.is_alphanumeric()
        });
    if title.is_empty() || has_domain || has_path || title.to_ascii_lowercase().contains("mailto:")
    {
        return None;
    }
    let mut escaped = String::new();
    for character in title.chars() {
        match character {
            '@' => escaped.push('＠'),
            '\\' | '*' | '_' | '~' | '`' | '|' | '>' | '<' | '[' | ']' | '(' | ')' | '#' | '!' => {
                escaped.push('\\');
                escaped.push(character);
            }
            _ => escaped.push(character),
        }
    }
    Some(escaped)
}
