use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    #[default]
    #[serde(skip)]
    Legacy,
    Git,
    Folder,
}

/// A project the user added to the sidebar. Orca shows the workspaces you
/// opened, not every folder that happens to have agent transcripts, so this
/// list is the source of truth and indexed history only enriches it.
#[derive(Clone, Serialize, Deserialize)]
pub struct Project {
    #[serde(default, deserialize_with = "read_id")]
    pub id: String,
    #[serde(default)]
    kind: Kind,
    pub path: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attached: Vec<String>,
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}

fn read_id<'de, D: serde::Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    let id = String::deserialize(de)?;
    if id.trim().is_empty() {
        return Err(serde::de::Error::custom("empty project ID"));
    }
    Ok(id)
}

fn random_id() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|err| anyhow::anyhow!("generate project ID: {err}"))?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

fn detect_kind(path: &Path) -> Kind {
    if checkout_git_dir(path).is_some() {
        Kind::Git
    } else {
        Kind::Folder
    }
}

pub fn store_path(root: &Path) -> PathBuf {
    root.join(".omnix").join("projects.json")
}

pub fn load(root: &Path) -> Result<Vec<Project>> {
    let _lock = crate::workspace::lock_store(&store_path(root))?;
    load_locked(root)
}

/// Caller holds the same sidecar lock for migration and every subsequent edit.
fn load_locked(root: &Path) -> Result<Vec<Project>> {
    let path = store_path(root);
    let mut list: Vec<Project> = match std::fs::read(&path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).with_context(|| format!("read {}", path.display()))?
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut paths = HashSet::new();
    let mut ids = HashSet::new();
    for p in &list {
        let path = Path::new(&p.path);
        if !path.is_absolute()
            || !paths.insert(path.canonicalize().unwrap_or_else(|_| path.to_owned()))
        {
            bail!("invalid or duplicate project path: {}", p.path);
        }
        if !p.id.is_empty() && !ids.insert(p.id.as_str()) {
            bail!("duplicate project ID: {}", p.id);
        }
    }
    if list
        .iter()
        .any(|p| p.id.is_empty() || p.kind == Kind::Legacy)
    {
        let mut ids: HashSet<String> = ids.into_iter().map(str::to_owned).collect();
        for p in &mut list {
            if p.id.is_empty() {
                p.id = random_id()?;
                if !ids.insert(p.id.clone()) {
                    bail!("generated duplicate project ID");
                }
            }
            if p.kind == Kind::Legacy {
                p.kind = if p.attached.is_empty() {
                    detect_kind(Path::new(&p.path))
                } else {
                    Kind::Folder
                };
            }
        }
        save(root, &list)?;
    }
    Ok(list)
}

fn save(root: &Path, list: &[Project]) -> Result<()> {
    let path = store_path(root);
    let tmp = path.with_extension(format!("{}.tmp", random_id()?));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    let result = (|| -> Result<()> {
        file.write_all(&serde_json::to_vec_pretty(list)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, &path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(tmp);
    }
    result?;
    Ok(())
}

/// Canonicalize so `/repo` and `/repo/` cannot both be added.
fn canonical(path: &str) -> Result<PathBuf> {
    let given = PathBuf::from(path);
    if !given.is_absolute() {
        bail!("project path must be absolute");
    }
    let real = std::fs::canonicalize(&given)
        .map_err(|err| anyhow::anyhow!("cannot open {}: {err}", given.display()))?;
    if !real.is_dir() {
        bail!("not a directory: {}", real.display());
    }
    Ok(real)
}

#[cfg(any(feature = "gui", test))]
pub fn add(root: &Path, path: &str) -> Result<(String, Vec<Project>)> {
    add_with_kind(root, path, false)
}

pub fn add_folder(root: &Path, path: &str) -> Result<(String, Vec<Project>)> {
    add_with_kind(root, path, true)
}

fn add_with_kind(root: &Path, path: &str, folder: bool) -> Result<(String, Vec<Project>)> {
    let real = canonical(path)?;
    let key = real
        .to_str()
        .context("project path is not UTF-8")?
        .to_owned();
    let _lock = crate::workspace::lock_store(&store_path(root))?;
    let mut list = load_locked(root)?;
    if let Some(p) = list
        .iter()
        .find(|p| path_matches(&p.path, &real, Some(&real)))
    {
        if folder && p.kind != Kind::Folder {
            bail!("already registered as a Git project: {key}");
        }
        return Ok((p.path.clone(), list));
    }
    let id = random_id()?;
    if list.iter().any(|p| p.id == id) {
        bail!("generated duplicate project ID");
    }
    list.push(Project {
        id,
        kind: if folder {
            Kind::Folder
        } else {
            detect_kind(&real)
        },
        name: real
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&key)
            .to_owned(),
        path: key.clone(),
        attached: Vec::new(),
        extra: Default::default(),
    });
    save(root, &list)?;
    Ok((key, list))
}

fn path_matches(stored: &str, given: &Path, real: Option<&Path>) -> bool {
    let stored = Path::new(stored);
    stored == given
        || real.is_some_and(|p| stored == p || stored.canonicalize().ok().as_deref() == Some(p))
}

/// Absolute paths also match stale registrations, so a deleted folder can be forgotten.
fn resolve_index(list: &[Project], selector: &str, folders_only: bool) -> Result<usize> {
    enum Key<'a> {
        Id(&'a str),
        Name(&'a str),
        Path(&'a Path, Option<PathBuf>),
    }
    let key = if let Some(id) = selector.strip_prefix("folder:").filter(|s| !s.is_empty()) {
        Key::Id(id)
    } else if let Some(name) = selector.strip_prefix("name:").filter(|s| !s.is_empty()) {
        Key::Name(name)
    } else {
        let path = Path::new(selector.strip_prefix("path:").unwrap_or(selector));
        if !path.is_absolute() {
            bail!("expected folder:<id>, name:<name> or an absolute folder path");
        }
        Key::Path(path, path.canonicalize().ok())
    };
    let mut matches = list.iter().enumerate().filter(|(_, p)| {
        (!folders_only || p.kind == Kind::Folder)
            && match &key {
                Key::Id(id) => p.id == *id,
                Key::Name(name) => p.name == *name,
                Key::Path(path, real) => path_matches(&p.path, path, real.as_deref()),
            }
    });
    let (index, _) = matches
        .next()
        .with_context(|| format!("unknown project or folder: {selector}"))?;
    if matches.next().is_some() {
        bail!("ambiguous selector: {selector}");
    }
    Ok(index)
}

pub fn resolve_folder<'a>(list: &'a [Project], selector: &str) -> Result<&'a Project> {
    Ok(&list[resolve_index(list, selector, true)?])
}

pub fn rename_folder(root: &Path, selector: &str, name: &str) -> Result<Vec<Project>> {
    let name = name.trim();
    if name.is_empty() || name.chars().any(char::is_control) {
        bail!("invalid folder name");
    }
    let _lock = crate::workspace::lock_store(&store_path(root))?;
    let mut list = load_locked(root)?;
    let index = resolve_index(&list, selector, true)?;
    list[index].name = name.to_owned();
    save(root, &list)?;
    Ok(list)
}

pub fn remove(root: &Path, path: &str) -> Result<Vec<Project>> {
    let _lock = crate::workspace::lock_store(&store_path(root))?;
    let mut list = load_locked(root)?;
    // The existing GUI path API may forget either kind. Prefixed selectors are folder-only.
    let index = resolve_index(&list, path, !Path::new(path).is_absolute())?;
    list.remove(index);
    save(root, &list)?;
    Ok(list)
}

/// Change only sidebar metadata. A checkout has at most one folder parent.
pub fn set_attachment(
    root: &Path,
    folder: &str,
    checkout: &str,
    attach: bool,
) -> Result<Vec<Project>> {
    let _lock = crate::workspace::lock_store(&store_path(root))?;
    let mut list = load_locked(root)?;
    let parent = resolve_index(&list, folder, true)?;
    if attach {
        if !Path::new(&list[parent].path).is_dir() {
            bail!("project folder does not exist");
        }
        let real = canonical(checkout)?;
        let out = crate::syscmd::command("git")
            .arg("-C")
            .arg(&real)
            .args(["rev-parse", "--show-toplevel"])
            .output()?;
        if !out.status.success() || !real.join(".git").exists() {
            bail!("select the root of a Git checkout");
        }
        let key = real
            .to_str()
            .context("checkout path is not UTF-8")?
            .to_owned();
        if path_matches(&list[parent].path, &real, Some(&real)) {
            bail!("cannot attach a folder to itself");
        }
        for p in &mut list {
            p.attached.retain(|a| !path_matches(a, &real, Some(&real)));
        }
        list[parent].attached.push(key);
    } else {
        let given = Path::new(checkout);
        if !given.is_absolute() {
            bail!("checkout path must be absolute");
        }
        let real = given.canonicalize().ok();
        list[parent]
            .attached
            .retain(|p| !path_matches(p, given, real.as_deref()));
    }
    save(root, &list)?;
    Ok(list)
}

/// One checkout of a project: the main folder or a linked `git worktree`.
#[derive(Debug, PartialEq, Serialize)]
pub struct Worktree {
    pub path: String,
    pub branch: String,
    pub primary: bool,
}

/// Linked worktrees beyond this are rare and would crowd the sidebar.
const MAX_WORKTREES: usize = 24;

/// `ref: refs/heads/main` -> `main`; a detached HEAD shows its short hash.
fn head_branch(git_dir: &Path) -> String {
    let head = std::fs::read_to_string(git_dir.join("HEAD")).unwrap_or_default();
    let head = head.trim();
    if let Some(name) = head.strip_prefix("ref: ") {
        return name.strip_prefix("refs/heads/").unwrap_or(name).to_string();
    }
    head.chars().take(7).collect()
}

fn checkout_git_dir(project: &Path) -> Option<PathBuf> {
    let dot_git = project.join(".git");
    if dot_git.is_dir() {
        return Some(dot_git);
    }
    let pointer = std::fs::read_to_string(dot_git).ok()?;
    Some(
        project.join(
            pointer
                .trim_end_matches(['\n', '\r'])
                .strip_prefix("gitdir: ")?,
        ),
    )
}

/// The checkouts of a project, read straight from `.git` so the sidebar never
/// spawns `git`. A folder that is not a repository has none; a linked worktree
/// added as its own project lists only itself.
pub fn worktrees(project: &Path) -> Vec<Worktree> {
    let Some(git_dir) = checkout_git_dir(project) else {
        return Vec::new();
    };
    let dot_git = project.join(".git");
    if git_dir != dot_git {
        return vec![Worktree {
            path: project.to_string_lossy().into_owned(),
            branch: head_branch(&git_dir),
            primary: true,
        }];
    }
    let mut out = vec![Worktree {
        path: project.to_string_lossy().into_owned(),
        branch: head_branch(&dot_git),
        primary: true,
    }];
    let Ok(entries) = std::fs::read_dir(dot_git.join("worktrees")) else {
        return out;
    };
    let mut linked: Vec<Worktree> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let meta = entry.path();
            let gitdir = std::fs::read_to_string(meta.join("gitdir")).ok()?;
            // gitdir points at `<worktree>/.git`; a pruned one is skipped.
            let pointer = Path::new(gitdir.trim_end_matches(['\r', '\n']));
            let pointer = if pointer.is_absolute() {
                pointer.to_owned()
            } else {
                meta.join(pointer)
            };
            if !pointer.is_file() {
                return None;
            }
            let checkout = pointer.parent()?.canonicalize().ok()?;
            Some(Worktree {
                path: checkout.to_string_lossy().into_owned(),
                branch: head_branch(&meta),
                primary: false,
            })
        })
        .collect();
    linked.sort_by(|a, b| a.branch.cmp(&b.branch));
    linked.truncate(MAX_WORKTREES);
    out.extend(linked);
    out
}

#[cfg(any(feature = "gui", test))]
/// Saved projects with their checkouts, for the sidebar.
pub fn rows(list: &[Project]) -> Vec<serde_json::Value> {
    list.iter().map(row).collect()
}

pub fn folder_rows(list: &[Project]) -> Vec<serde_json::Value> {
    list.iter()
        .filter(|p| p.kind == Kind::Folder)
        .map(row)
        .collect()
}

fn row(p: &Project) -> serde_json::Value {
    let mut trees: Vec<_> = if p.kind == Kind::Git {
        worktrees(Path::new(&p.path))
            .into_iter()
            .map(|t| serde_json::json!(t))
            .collect()
    } else {
        Vec::new()
    };
    for path in &p.attached {
        let branch = checkout_git_dir(Path::new(path))
            .map(|dir| head_branch(&dir))
            .unwrap_or_default();
        trees
            .push(serde_json::json!({"path":path,"branch":branch,"primary":false,"attached":true}));
    }
    serde_json::json!({
        "path": p.path,
        "name": p.name,
        "kind": p.kind,
        "id": p.id,
        "selector": if p.kind == Kind::Folder { format!("folder:{}", p.id) } else { p.path.clone() },
        "worktrees": trees,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("omnix-proj-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn seed(root: &Path, entries: serde_json::Value) -> Vec<u8> {
        let path = store_path(root);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let bytes = serde_json::to_vec(&entries).unwrap();
        std::fs::write(path, &bytes).unwrap();
        bytes
    }

    #[test]
    fn simultaneous_legacy_migration_and_add_preserve_id_and_metadata() {
        let root = crate::control::TestDir::new("omnix-folder-migrate");
        let old = root.join("old");
        let new = root.join("new");
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir(&new).unwrap();
        seed(
            &root,
            serde_json::json!([{"path":old,"name":"kept","attached":[new],"custom":42}]),
        );
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            let reader = s.spawn(|| {
                barrier.wait();
                load(&root).unwrap()[0].id.clone()
            });
            barrier.wait();
            let (_, list) = add_folder(&root, new.to_str().unwrap()).unwrap();
            assert_eq!(list[0].id, reader.join().unwrap());
            assert_ne!(list[0].id, list[1].id);
        });
        let path = store_path(&root);
        let disk = std::fs::read(&path).unwrap();
        let saved: serde_json::Value = serde_json::from_slice(&disk).unwrap();
        assert_eq!(saved[0]["custom"], 42);
        assert_eq!(saved[0]["attached"], serde_json::json!([new]));
        let loaded = load(&root).unwrap();
        assert_eq!(
            saved[0]["id"],
            resolve_folder(&loaded, "name:kept").unwrap().id
        );
        assert_eq!(loaded.len(), 2);
        assert_eq!(disk, std::fs::read(path).unwrap());
    }

    #[test]
    fn duplicate_ids_paths_and_invalid_fields_never_overwrite_store() {
        let root = crate::control::TestDir::new("omnix-folder-invalid");
        let a = root.join("a");
        let b = root.join("b");
        for entries in [
            serde_json::json!([{"path":a,"id":"x"},{"path":b,"id":"x"}]),
            serde_json::json!([{"path":a},{"path":a}]),
            serde_json::json!([{"path":a},{"path":b,"kind":"unknown"}]),
            serde_json::json!([{"path":a,"id":""}]),
        ] {
            let before = seed(&root, entries);
            assert!(load(&root).is_err());
            assert!(remove(&root, a.to_str().unwrap()).is_err());
            assert_eq!(std::fs::read(store_path(&root)).unwrap(), before);
        }
    }

    #[test]
    fn folder_id_survives_rename_and_paths_survive_deletion() {
        let root = crate::control::TestDir::new("omnix-folder-select");
        let a = root.join("a/same");
        let b = root.join("b/same");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let (path, _) = add(&root, a.to_str().unwrap()).unwrap();
        let (_, list) = add(&root, b.to_str().unwrap()).unwrap();
        let selector = rows(&list)[0]["selector"].as_str().unwrap().to_owned();
        assert!(rename_folder(&root, "name:same", "wrong").is_err());
        assert!(remove(&root, "name:same").is_err());
        assert!(rename_folder(&root, &selector, "  ").is_err());
        let list = rename_folder(&root, &selector, "new label").unwrap();
        assert_eq!(resolve_folder(&list, "name:new label").unwrap().path, path);
        std::fs::remove_dir(&a).unwrap();
        let list = load(&root).unwrap();
        for key in [&selector, &format!("path:{path}"), &path] {
            assert_eq!(resolve_folder(&list, key).unwrap().name, "new label");
        }
        assert!(resolve_folder(&list, "path:relative").is_err());
        let list = remove(&root, &selector).unwrap();
        assert!(resolve_folder(&list, &selector).is_err());
        assert_eq!(
            resolve_folder(&list, "name:same").unwrap().path,
            b.canonicalize().unwrap().to_str().unwrap()
        );
    }

    #[test]
    fn explicit_folder_and_auto_git_registration_do_not_conflict_silently() {
        let root = crate::control::TestDir::new("omnix-folder-kind");
        let repo = root.join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let path = repo.to_str().unwrap();
        let (canonical, list) = add(&root, path).unwrap();
        assert_eq!(rows(&list)[0]["kind"], "git");
        assert!(resolve_folder(&list, path).is_err());
        assert!(add_folder(&root, path).is_err());
        remove(&root, &canonical).unwrap();
        let (_, list) = add_folder(&root, path).unwrap();
        let id = &list[0].id;
        assert_eq!(add_folder(&root, path).unwrap().1[0].id, *id);
        assert_eq!(add(&root, path).unwrap().1[0].id, *id);
        let view = rows(&load(&root).unwrap());
        assert_eq!(view[0]["kind"], "folder");
        assert_eq!(view[0]["worktrees"], serde_json::json!([]));
    }

    #[test]
    fn attach_reparent_and_forget_keep_checkout_on_disk() {
        let root = crate::control::TestDir::new("omnix-folders");
        let other = root.join("other");
        let repo = root.join("checkout");
        std::fs::create_dir_all(other.join(".git")).unwrap();
        assert!(
            crate::syscmd::command("git")
                .arg("init")
                .arg(&repo)
                .output()
                .unwrap()
                .status
                .success()
        );
        let (a, _) = add(&root, root.to_str().unwrap()).unwrap();
        let (_, list) = add_folder(&root, other.to_str().unwrap()).unwrap();
        let b = rows(&list)[1]["selector"].as_str().unwrap().to_owned();
        let checkout = repo.canonicalize().unwrap().to_str().unwrap().to_owned();
        assert!(set_attachment(&root, &a, root.to_str().unwrap(), true).is_err());
        set_attachment(&root, &a, &checkout, true).unwrap();
        let view = rows(&set_attachment(&root, &b, &checkout, true).unwrap());
        assert_eq!(view[0]["worktrees"], serde_json::json!([]));
        assert_eq!(view[1]["kind"], "folder");
        assert_eq!(view[1]["worktrees"][0]["path"], checkout);
        assert!(
            rows(&set_attachment(&root, &b, &checkout, false).unwrap())[1]["worktrees"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        set_attachment(&root, &b, &checkout, true).unwrap();
        remove(&root, &b).unwrap();
        assert!(repo.join(".git/HEAD").is_file());
    }

    #[test]
    fn writes_preserve_invalid_registry() {
        let root = crate::control::TestDir::new("omnix-corrupt-projects");
        let path = store_path(&root);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"[").unwrap();
        assert!(add(&root, root.to_str().unwrap()).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"[");
    }

    #[test]
    fn add_dedupes_and_remove_drops() {
        let root = temp_root("add");
        let dir = root.join("repo");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.to_string_lossy().into_owned();

        let (_, list) = add(&root, &format!("{path}/")).unwrap();
        assert_eq!(list.len(), 1, "trailing slash is the same project");
        assert_eq!(list[0].name, "repo");

        let (_, list) = add(&root, &path).unwrap();
        assert_eq!(list.len(), 1, "second add is a no-op");

        let list = remove(&root, &list[0].path).unwrap();
        assert!(list.is_empty(), "remove drops it from the store");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn worktrees_come_from_the_git_folder() {
        let root = temp_root("wt");
        let main = root.join("repo");
        let git = main.join(".git");
        std::fs::create_dir_all(git.join("worktrees").join("feat")).unwrap();
        std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let linked = root.join("repo-feat");
        std::fs::create_dir_all(&linked).unwrap();
        let meta = git.join("worktrees").join("feat");
        std::fs::write(meta.join("HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        std::fs::write(
            meta.join("gitdir"),
            format!("{}\n", linked.join(".git").display()),
        )
        .unwrap();
        std::fs::write(linked.join(".git"), format!("gitdir: {}\n", meta.display())).unwrap();
        // A pruned worktree whose folder is gone stays out of the list.
        let gone = git.join("worktrees").join("gone");
        std::fs::create_dir_all(&gone).unwrap();
        std::fs::write(
            gone.join("gitdir"),
            root.join("missing/.git").to_string_lossy().as_bytes(),
        )
        .unwrap();

        let list = worktrees(&main);
        assert_eq!(list.len(), 2, "{list:?}");
        assert_eq!(list[0].branch, "main");
        assert!(list[0].primary);
        assert_eq!(list[1].branch, "feature/x");
        assert_eq!(list[1].path, linked.to_string_lossy());
        assert!(!list[1].primary);

        let own = worktrees(&linked);
        assert_eq!(own.len(), 1, "a linked worktree added alone lists itself");
        assert_eq!(own[0].branch, "feature/x");

        std::fs::write(meta.join("HEAD"), "0123456789abcdef\n").unwrap();
        assert_eq!(worktrees(&main)[1].branch, "0123456");
        assert!(
            worktrees(&root).is_empty(),
            "plain folders have no checkouts"
        );
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn rejects_relative_and_missing_paths() {
        let root = temp_root("reject");
        assert!(add(&root, "relative/dir").is_err());
        assert!(add(&root, "/definitely/missing/omnix-project").is_err());
        std::fs::remove_dir_all(&root).ok();
    }
}
