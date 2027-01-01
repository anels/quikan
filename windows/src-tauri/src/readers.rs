//! The threads that read the document's images and media off the main thread.

use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, PoisonError};

type Job = Box<dyn FnOnce() + Send>;

/// Documents whose files are read at the same time.
const MAX_READERS: usize = 4;

/// One thread for each opened document, reading one file at a time, so a page of
/// large pictures is never all in memory. A read that hangs, as on a share that
/// went away, holds up its own document but not the one opened after it.
#[derive(Default)]
pub struct Readers {
    /// The newest document that asked, and where its jobs go.
    newest: Mutex<Option<(u64, Sender<Job>)>>,
    running: Arc<AtomicUsize>,
}

impl Readers {
    /// Runs `job`, a read for `document`, once the ones before it are done.
    pub fn run(&self, document: u64, job: impl FnOnce() + Send + 'static) {
        let mut newest = self.newest.lock().unwrap_or_else(PoisonError::into_inner);
        let known = newest.as_ref().is_some_and(|(of, _)| *of == document);
        // At the limit it goes behind the newest one, which may be free by then.
        if newest.is_none() || (!known && self.running.load(Ordering::SeqCst) < MAX_READERS) {
            // The one before finishes its jobs and ends: nothing else holds its sender.
            *newest = Some((document, self.start()));
        }
        if let Some((_, jobs)) = newest.as_ref() {
            let _ = jobs.send(Box::new(job));
        }
    }

    fn start(&self) -> Sender<Job> {
        let running = self.running.clone();
        running.fetch_add(1, Ordering::SeqCst);
        let (sender, jobs) = mpsc::channel::<Job>();
        std::thread::spawn(move || {
            for job in jobs {
                // One that panics must not take those behind it along.
                let _ = std::panic::catch_unwind(AssertUnwindSafe(job));
            }
            running.fetch_sub(1, Ordering::SeqCst);
        });
        sender
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    const SOON: Duration = Duration::from_secs(5);

    /// A job that hangs until the returned sender is dropped.
    fn stall(readers: &Readers, document: u64) -> mpsc::Sender<()> {
        let (release, held) = mpsc::channel::<()>();
        let (started, running) = mpsc::channel();
        readers.run(document, move || {
            let _ = started.send(());
            let _ = held.recv();
        });
        // At the limit it waits its turn.
        let _ = running.recv_timeout(Duration::from_millis(300));
        release
    }

    fn answer(readers: &Readers, document: u64) -> mpsc::Receiver<u64> {
        let (sender, receiver) = mpsc::channel();
        readers.run(document, move || sender.send(document).unwrap());
        receiver
    }

    #[test]
    fn a_read_that_hangs_does_not_hold_up_the_next_document() {
        let readers = Readers::default();
        let release = stall(&readers, 1);
        let waiting = answer(&readers, 1);
        assert_eq!(answer(&readers, 2).recv_timeout(SOON), Ok(2));
        // Its own document reads one file at a time.
        assert!(waiting.try_recv().is_err());
        drop(release);
        assert_eq!(
            waiting.recv_timeout(SOON),
            Ok(1),
            "every request is answered"
        );
    }

    #[test]
    fn only_a_few_documents_are_read_at_once() {
        let readers = Readers::default();
        let limit = MAX_READERS as u64;
        let held: Vec<_> = (0..limit)
            .map(|document| stall(&readers, document))
            .collect();
        let over = answer(&readers, limit);
        assert!(over.recv_timeout(Duration::from_millis(500)).is_err());
        drop(held);
        assert_eq!(over.recv_timeout(SOON), Ok(limit));
        // The finished ones make room again.
        let deadline = std::time::Instant::now() + SOON;
        while readers.running.load(Ordering::SeqCst) > 1 && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let _held = stall(&readers, limit + 1);
        assert_eq!(
            answer(&readers, limit + 2).recv_timeout(SOON),
            Ok(limit + 2)
        );
    }

    #[test]
    fn a_read_that_panics_does_not_stop_the_ones_after_it() {
        let readers = Readers::default();
        readers.run(1, || panic!("a read failed"));
        assert_eq!(answer(&readers, 1).recv_timeout(SOON), Ok(1));
    }
}
