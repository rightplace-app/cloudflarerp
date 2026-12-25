//! Whether SQL for D1 (SQLite) certainly only reads. When in doubt it does not.

/// The statements as upper-case words and single signs; quoted text is `?`. `None` for what
/// SQLite could read in another way than this does.
fn statements(sql: &str) -> Option<Vec<Vec<String>>> {
    let mut all = vec![Vec::new()];
    let mut letters = sql.chars().peekable();
    while let Some(c) = letters.next() {
        match c {
            // A name such as `$a(')` would hide a quote.
            '\0' | '$' | '@' | '#' | ':' => return None,
            '-' if letters.peek() == Some(&'-') => while letters.next().is_some_and(|c| c != '\n') {},
            '/' if letters.peek() == Some(&'*') => {
                letters.next();
                let mut last = ' ';
                while let Some(c) = letters.next() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
            }
            '\'' | '"' | '`' | '[' => {
                let end = if c == '[' { ']' } else { c };
                loop {
                    let inside = letters.next()?;
                    if inside == end {
                        // Twice is the sign itself.
                        if end != ']' && letters.peek() == Some(&end) {
                            letters.next();
                            continue;
                        }
                        break;
                    }
                }
                all.last_mut()?.push("?".to_owned());
            }
            ';' => all.push(Vec::new()),
            c if c.is_whitespace() => {}
            c if c.is_alphanumeric() || c == '_' => {
                let mut word = c.to_string();
                while let Some(next) = letters.next_if(|c| c.is_alphanumeric() || *c == '_') {
                    word.push(next);
                }
                all.last_mut()?.push(word.to_ascii_uppercase());
            }
            other => all.last_mut()?.push(other.to_string()),
        }
    }
    all.retain(|statement| !statement.is_empty());
    Some(all)
}

const READING_PRAGMAS: &[&str] = &["TABLE_INFO", "TABLE_XINFO", "TABLE_LIST", "INDEX_LIST", "INDEX_INFO", "INDEX_XINFO", "FOREIGN_KEY_LIST"];

pub fn only_reads(sql: &str) -> bool {
    let Some(all) = statements(sql) else { return false };
    !all.is_empty() && all.iter().all(|statement| {
        let word = |at: usize| statement.get(at).map(String::as_str).unwrap_or_default();
        match word(0) {
            "SELECT" | "EXPLAIN" => true,
            // `WITH … DELETE` writes. `replace(…)` is a function, `REPLACE INTO` is not.
            "WITH" => !statement.iter().enumerate().any(|(at, one)| matches!(one.as_str(), "INSERT" | "UPDATE" | "DELETE") || (one == "REPLACE" && word(at + 1) == "INTO")),
            "PRAGMA" => READING_PRAGMAS.contains(&word(1)) && !statement.iter().any(|one| one == "="),
            _ => false,
        }
    })
}

#[test]
fn only_sql_that_certainly_reads_runs_unasked() {
    for sql in [
        "SELECT * FROM t", " select 1; ", "-- note\nSELECT ';DELETE FROM t' FROM \"a;b\"", "/* a */ WITH x AS (SELECT 1) SELECT replace(a, 'x', 'y') FROM x",
        "PRAGMA table_info('t')", "EXPLAIN QUERY PLAN SELECT 1", "SELECT 'it''s'; SELECT [a]", "SELECT a FROM t WHERE b = ?", "SELECT \"a\"\"; DELETE FROM t; \"",
    ] {
        assert!(only_reads(sql), "{sql}");
    }
    for sql in [
        "", ";", "DELETE FROM t", "SELECT 1; DROP TABLE t", "WITH x AS (SELECT 1) DELETE FROM t", "WITH x AS (SELECT 1) REPLACE INTO t SELECT * FROM x", "PRAGMA user_version = 3",
        "PRAGMA writable_schema", "INSERT INTO t VALUES (1)", "SELECT 'open", "SELECT $x('); DELETE FROM t; --')", "SELECT 1 /* a */; UPDATE t SET a = 1", "SELECT 1 --\n; DELETE FROM t",
        "\u{feff}SELECT 1", "ATTACH 'x' AS y", "VACUUM", "ANALYZE",
    ] {
        assert!(!only_reads(sql), "{sql}");
    }
}
