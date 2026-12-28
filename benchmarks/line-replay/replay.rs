use std::future::Future;
use std::hint::black_box;
use std::io;
use std::task::{Context, Poll, Waker};
use std::time::Instant;

struct KeptStdout {
    position: u64,
    frames: std::vec::IntoIter<(u64, Vec<u8>)>,
    pause: bool,
    interrupt: bool,
}

impl KeptStdout {
    async fn chunk(&mut self) -> Option<(u64, Vec<u8>)> {
        if self.interrupt && !self.pause {
            self.pause = true;
            std::future::pending::<()>().await;
        }
        self.pause = false;
        self.frames.next()
    }
}

mod old {
    include!("old-lines.rs");
}
mod scalar {
    include!("scalar-lines.rs");
}
mod new {
    include!("new-lines.rs");
}

fn source(data: &[u8], size: usize, interrupt: bool) -> KeptStdout {
    let frames = data
        .chunks(size)
        .enumerate()
        .map(|(i, b)| ((i * size) as u64, b.to_vec()))
        .collect::<Vec<_>>()
        .into_iter();
    KeptStdout {
        position: 0,
        frames,
        interrupt,
        pause: false,
    }
}

macro_rules! replay {
    ($m:ident) => {
        fn $m(input: KeptStdout, skip: u64) -> io::Result<Vec<(String, u64)>> {
            use $m::KeptLines;
            let mut lines: KeptLines = input.$m();
            lines.skip_to(skip)?;
            let mut cx = Context::from_waker(Waker::noop());
            let mut out = Vec::new();
            loop {
                let mut read = std::pin::pin!(lines.next_line());
                match read.as_mut().poll(&mut cx) {
                    Poll::Pending => continue,
                    Poll::Ready(Ok(Some(pair))) => out.push(pair),
                    Poll::Ready(Ok(None)) => return Ok(out),
                    Poll::Ready(Err(e)) => return Err(e),
                }
            }
        }
    };
}
replay!(old);
replay!(scalar);
replay!(new);

fn expected(data: &[u8], skip: usize) -> Vec<(String, u64)> {
    let mut end = skip;
    data[skip..]
        .split_inclusive(|b| *b == b'\n')
        .map(|b| {
            end += b.len();
            let line = match b.strip_suffix(b"\n") {
                Some(line) => line.strip_suffix(b"\r").unwrap_or(line),
                None => b,
            };
            (String::from_utf8_lossy(line).into_owned(), end as u64)
        })
        .collect()
}

fn main() {
    let mut data = "入口\r\n🌿\n\nmore\n".as_bytes().to_vec();
    data.extend_from_slice(b"\xFF\xFD\nend\r");
    let mut checks = 0;
    for size in 1..=data.len() + 1 {
        for skip in 0..=data.len() {
            for run in [old, scalar, new] {
                let got = run(source(&data, size, true), skip as u64);
                if skip == 0 || data[skip - 1] == b'\n' {
                    assert_eq!(got.unwrap(), expected(&data, skip));
                } else {
                    assert_eq!(got.unwrap_err().kind(), io::ErrorKind::InvalidData);
                }
                checks += 1;
            }
        }
    }
    println!("Verified {checks} interrupted reads and resume offsets");
    let cases = [
        ("short", 256, 65536, 1 << 22),
        ("misaligned", 299, 8192, 299 * 14031),
        ("crossing", 65537, 8192, 65537 * 64),
        ("ordinary", 2048, 8192, 1 << 22),
        ("fragmented", 32768, 8192, 1 << 22),
        ("large", 1 << 20, 65536, 1 << 22),
        ("history", 1 << 23, 65536, 1 << 23),
        ("pipe", 1 << 22, 8192, 1 << 22),
    ];
    let total = cases.len() * 6;
    let mut step = 0;
    println!("::orx:: {{\"phase\":\"measure\",\"step\":0,\"of\":{total}}}");
    for (name, width, size, n) in cases {
        let mut input = vec![b'a'; n];
        for line in input.chunks_mut(width) {
            line[..9].copy_from_slice(b"{\"text\":\"");
            line[width - 3..].copy_from_slice(b"\"}\n");
        }
        let want = expected(&input, 0);
        for round in 0..=6 {
            let mut times = [0f64; 3];
            let order = [
                [0, 1, 2],
                [2, 1, 0],
                [0, 1, 2],
                [1, 2, 0],
                [0, 2, 1],
                [1, 0, 2],
                [2, 0, 1],
            ][round];
            for i in order {
                let frames = source(&input, size, false);
                let run = [old, scalar, new][i];
                let start = Instant::now();
                let got = black_box(run(black_box(frames), 0).unwrap());
                times[i] = start.elapsed().as_secs_f64() * 1000.;
                assert_eq!(got, want);
            }
            if round == 0 {
                continue;
            }
            step += 1;
            println!("::orx:: {{\"row\":\"reader\",\"m\":{{\"case\":\"{name}\",\"round\":{round},\"width\":{width},\"chunk\":{size},\"bytes\":{n},\"oldMs\":{},\"scalarMs\":{},\"newMs\":{},\"ratio\":{},\"vsScalar\":{},\"order\":\"{order:?}\"}}}}", times[0],times[1],times[2],times[0]/times[2],times[1]/times[2]);
            println!("::orx:: {{\"phase\":\"measure\",\"step\":{step},\"of\":{total},\"m\":{{\"verified\":{step}}}}}");
        }
    }
}
