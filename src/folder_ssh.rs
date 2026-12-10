//! Folder metadata only. SSH executes one fixed command; paths and names travel as JSON on stdin.
use anyhow::{Context, Result, bail, ensure};
use std::io::{Read, Write};
use std::process::Stdio;

const WIRE: &str = "--stdin-args";
const LIMIT: usize = 64 * 1024;

fn target(args: &[String]) -> Result<Option<(&str, std::ops::Range<usize>)>> {
    let mut found = None;
    let mut i = 0;
    while i < args.len() {
        let start = i;
        let value = if args[i] == "--environment" {
            i += 1;
            args.get(i).context("missing --environment value")?.as_str()
        } else if let Some(value) = args[i].strip_prefix("--environment=") {
            value
        } else {
            i += 1;
            continue;
        };
        ensure!(found.is_none(), "multiple environment selectors");
        i += 1;
        found = Some((value, start..i));
    }
    Ok(found)
}

pub fn receive(args: &[String]) -> Result<Option<Vec<String>>> {
    if args != [WIRE] {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= LIMIT, "folder request too large");
    let args: Vec<String> = serde_json::from_slice(&bytes)?;
    ensure!(
        !args.iter().any(|s| s == WIRE) && target(&args)?.is_none(),
        "nested folder routing is not allowed"
    );
    Ok(Some(args))
}

pub fn dispatch(args: &[String]) -> Result<bool> {
    let Some((environment, range)) = target(args)? else {
        return Ok(false);
    };
    if environment == "local" {
        return Ok(false);
    }
    let Some(host) = environment.strip_prefix("ssh:") else {
        bail!("unsupported environment: {environment}");
    };
    ensure!(
        host.as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
            && host
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
        "use an SSH config host alias"
    );
    let request: Vec<_> = args[..range.start]
        .iter()
        .chain(&args[range.end..])
        .collect();
    ensure!(
        !request.iter().any(|s| s.as_str() == WIRE),
        "reserved folder option"
    );
    let bytes = serde_json::to_vec(&request)?;
    ensure!(bytes.len() <= LIMIT, "folder request too large");
    let mut child = crate::syscmd::command("ssh")
        .args([
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=10",
            "--",
            host,
            "omnix folder --stdin-args",
        ])
        .stdin(Stdio::piped())
        .spawn()
        .context("start OpenSSH")?;
    let write = child
        .stdin
        .take()
        .context("missing SSH stdin")?
        .write_all(&bytes);
    let status = child.wait()?;
    ensure!(
        status.success(),
        "SSH folder command on {host} failed: {status}"
    );
    write?;
    Ok(true)
}
