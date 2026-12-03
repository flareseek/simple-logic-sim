//! Sample selected committed pins once per settled edge or input change.
//! Circuit IDs are resolved when armed. The hot path only reads signal slots.
use crate::circuit::Circuit;
use crate::signal::Signal;
use serde::Deserialize;
use std::collections::VecDeque;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    node: String,
    #[serde(default)]
    pin: usize,
}

#[derive(Clone, Copy)]
struct Channel {
    slot: usize,
    width: u8,
}

impl Pin {
    fn resolve(&self, circuit: &Circuit) -> Result<Channel, String> {
        let &index = circuit
            .by_id
            .get(&self.node)
            .ok_or_else(|| format!("Unknown observed component '{}'", self.node))?;
        let node = &circuit.nodes[index];
        if self.pin >= node.output_count() {
            return Err(format!("'{}' has no observed pin {}", self.node, self.pin));
        }
        let slot = if node.kind.is_observer() {
            node.inputs[0].unwrap_or(node.first_output)
        } else {
            node.first_output + self.pin
        };
        Ok(Channel {
            slot,
            width: node.output_pin_width(self.pin),
        })
    }
}

impl Channel {
    fn bit(self) -> Result<Self, String> {
        if self.width == 1 {
            Ok(self)
        } else {
            Err("A strobe, direction or edge trigger requires a one-bit signal".into())
        }
    }

    fn known_pattern(self, bits: &str) -> Result<Signal, String> {
        let pattern = Signal::parse(bits, self.width)?;
        if pattern.known != Signal::width_mask(self.width) {
            return Err("Breakpoint values must contain only 0 and 1".into());
        }
        Ok(pattern)
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Edge {
    #[default]
    Rising,
    Falling,
    Change,
}

struct Transition {
    channel: Channel,
    edge: Edge,
    previous: Signal,
}

impl Transition {
    fn new(pin: &Pin, edge: Edge, circuit: &Circuit, levels: &[Signal]) -> Result<Self, String> {
        let channel = pin.resolve(circuit)?;
        if !matches!(edge, Edge::Change) {
            channel.bit()?;
        }
        Ok(Self {
            channel,
            edge,
            previous: levels[channel.slot],
        })
    }

    fn sample(&mut self, levels: &[Signal]) -> bool {
        let next = levels[self.channel.slot];
        let previous = std::mem::replace(&mut self.previous, next);
        match self.edge {
            Edge::Rising => previous == Signal::ZERO && next == Signal::ONE,
            Edge::Falling => previous == Signal::ONE && next == Signal::ZERO,
            Edge::Change => previous != next,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    display: Option<DisplayConfig>,
    audio: Option<AudioConfig>,
    bus: Option<BusConfig>,
    trigger: Option<TriggerConfig>,
    breakpoint: Option<BreakConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AudioConfig {
    sample: Pin,
    clock: Pin,
}

const AUDIO_CHUNK: usize = 512;
const AUDIO_LIMIT: usize = 8192;
pub(crate) const AUDIO_RATE: u32 = 48_000;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum AudioTiming {
    Strobe,
    MasterEdge,
    PlaybackClock,
}

fn record_pcm(samples: &mut VecDeque<u8>, level: u8) {
    if samples.len() == AUDIO_LIMIT {
        samples.pop_front();
    }
    samples.push_back(level);
}

struct Audio {
    sample_slot: usize,
    full_scale: u16,
    clock: Transition,
    held_level: u8,
    edge_rate: u64,
    pcm_phase: u64,
    samples: VecDeque<u8>,
    edge_samples: VecDeque<u8>,
}

impl Audio {
    fn new(cfg: AudioConfig, circuit: &Circuit, levels: &[Signal]) -> Result<Self, String> {
        let sample = cfg.sample.resolve(circuit)?;
        if !(1..=8).contains(&sample.width) {
            return Err("Audio samples require 1–8 bits".into());
        }
        Ok(Self {
            sample_slot: sample.slot,
            full_scale: Signal::width_mask(sample.width) as u16,
            clock: Transition::new(&cfg.clock, Edge::Rising, circuit, levels)?,
            held_level: 128,
            edge_rate: 0,
            pcm_phase: 0,
            samples: VecDeque::new(),
            edge_samples: VecDeque::new(),
        })
    }

    fn sample(&mut self, levels: &[Signal], master_edge: bool, timing: AudioTiming) {
        let previous = self.held_level;
        if self.clock.sample(levels) {
            let level = levels[self.sample_slot];
            self.held_level = if level.known == u128::from(self.full_scale) {
                (level.bits as u16 * 255 / self.full_scale) as u8
            } else {
                128 // Unsigned PCM silence for an unknown or floating sample.
            };
            if timing != AudioTiming::PlaybackClock {
                record_pcm(&mut self.samples, self.held_level);
            }
        }
        if master_edge {
            match timing {
                AudioTiming::MasterEdge => record_pcm(&mut self.edge_samples, self.held_level),
                AudioTiming::PlaybackClock if self.edge_rate > 0 => {
                    self.pcm_phase += u64::from(AUDIO_RATE);
                    if self.pcm_phase >= self.edge_rate {
                        self.pcm_phase -= self.edge_rate;
                        // A sample between two edges sees the previous held value.
                        // A sample exactly on this edge sees the settled strobe.
                        let value = if self.pcm_phase == 0 {
                            self.held_level
                        } else {
                            previous
                        };
                        record_pcm(&mut self.edge_samples, value);
                    }
                }
                _ => {}
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TriggerConfig {
    signal: Pin,
    edge: Edge,
    value: Option<String>,
}

struct Trigger {
    transition: Transition,
    value: Option<Signal>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BusConfig {
    address: Pin,
    data: Pin,
    rw: Pin,
    strobe: Option<Pin>,
    #[serde(default)]
    edge: Edge,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BreakConfig {
    address: String,
    data: Option<String>,
    rw: Option<Direction>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Read,
    Write,
}

struct Breakpoint {
    address: Signal,
    data: Option<Signal>,
    rw: Option<Signal>,
}

#[derive(Clone, Copy)]
struct Transaction {
    edge: u64,
    address: Signal,
    data: Signal,
    rw: Signal,
}

impl Breakpoint {
    fn matches(&self, row: Transaction) -> bool {
        row.address == self.address
            && row.rw.known == 1
            && self.data.is_none_or(|d| row.data == d)
            && self.rw.is_none_or(|r| row.rw == r)
    }
}

struct Bus {
    address: Channel,
    data: Channel,
    rw: Channel,
    strobe: Option<Transition>,
    breakpoint: Option<Breakpoint>,
    history: VecDeque<Transaction>,
}

const TRACE_LIMIT: usize = 256;

impl Bus {
    fn new(
        cfg: BusConfig,
        bp: Option<BreakConfig>,
        circuit: &Circuit,
        levels: &[Signal],
    ) -> Result<Self, String> {
        let address = cfg.address.resolve(circuit)?;
        let data = cfg.data.resolve(circuit)?;
        let rw = cfg.rw.resolve(circuit)?.bit()?;
        if matches!(cfg.edge, Edge::Change) {
            return Err("Bus strobes use a rising or falling edge".into());
        }
        let strobe = cfg
            .strobe
            .map(|pin| Transition::new(&pin, cfg.edge, circuit, levels))
            .transpose()?;
        let breakpoint = bp
            .map(|b| {
                Ok::<_, String>(Breakpoint {
                    address: address.known_pattern(&b.address)?,
                    data: b
                        .data
                        .as_deref()
                        .map(|s| data.known_pattern(s))
                        .transpose()?,
                    rw: b.rw.map(|rw| match rw {
                        Direction::Read => Signal::ONE,
                        Direction::Write => Signal::ZERO,
                    }),
                })
            })
            .transpose()?;
        Ok(Self {
            address,
            data,
            rw,
            strobe,
            breakpoint,
            history: VecDeque::new(),
        })
    }

    fn sample(&mut self, levels: &[Signal], edge: u64, clock_toggled: bool) -> bool {
        if !self
            .strobe
            .as_mut()
            .map_or(clock_toggled, |s| s.sample(levels))
        {
            return false;
        }
        let row = Transaction {
            edge,
            address: levels[self.address.slot],
            data: levels[self.data.slot],
            rw: levels[self.rw.slot],
        };
        if self.history.len() == TRACE_LIMIT {
            self.history.pop_front();
        }
        self.history.push_back(row);
        self.breakpoint.as_ref().is_some_and(|b| b.matches(row))
    }

    fn take_trace(&mut self) -> String {
        // Each row has fixed JSON keys, decimal edge digits and four-state ASCII signals.
        let row_bytes = 64 + usize::from(self.address.width) + usize::from(self.data.width);
        let mut bytes = Vec::with_capacity(2 + self.history.len() * row_bytes);
        bytes.push(b'[');
        for (index, row) in self.history.drain(..).enumerate() {
            if index != 0 {
                bytes.push(b',');
            }
            bytes.extend_from_slice(br#"{"edge":"#);
            serde_json::to_writer(&mut bytes, &row.edge).unwrap();
            bytes.extend_from_slice(br#","address":""#);
            row.address.write_binary(self.address.width, &mut bytes);
            bytes.extend_from_slice(br#"","data":""#);
            row.data.write_binary(self.data.width, &mut bytes);
            bytes.extend_from_slice(br#"","rw":""#);
            row.rw.write_binary(1, &mut bytes);
            bytes.extend_from_slice(br#""}"#);
        }
        bytes.push(b']');
        String::from_utf8(bytes).expect("ASCII trace")
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DisplayConfig {
    pixel: Pin,
    strobe: Pin,
    frame: Pin,
}

const PIXELS: usize = 256 * 240;

struct Display {
    pixel: Channel,
    strobe: Transition,
    frame: Transition,
    scanning: Vec<u8>,
    finished: Vec<u8>,
    ready: bool,
}

impl Display {
    fn new(cfg: DisplayConfig, circuit: &Circuit, levels: &[Signal]) -> Result<Self, String> {
        let pixel = cfg.pixel.resolve(circuit)?;
        if !matches!(pixel.width, 1..=8 | 16 | 24) {
            return Err(
                "Pixels require 1–8 bits (grayscale), 16 bits (RGB565) or 24 bits (RGB888)".into(),
            );
        }
        Ok(Self {
            pixel,
            strobe: Transition::new(&cfg.strobe, Edge::Rising, circuit, levels)?,
            frame: Transition::new(&cfg.frame, Edge::Rising, circuit, levels)?,
            scanning: Vec::new(),
            finished: Vec::new(),
            ready: false,
        })
    }

    fn color(&self, signal: Signal) -> [u8; 4] {
        let mask = Signal::width_mask(self.pixel.width);
        if signal.known != mask {
            return [255, 0, 255, 255];
        }
        let bits = signal.bits as u32;
        match self.pixel.width {
            24 => [(bits >> 16) as u8, (bits >> 8) as u8, bits as u8, 255],
            16 => [
                ((bits >> 11) * 255 / 31) as u8,
                (((bits >> 5) & 63) * 255 / 63) as u8,
                ((bits & 31) * 255 / 31) as u8,
                255,
            ],
            _ => {
                let gray = (bits * 255 / mask as u32) as u8;
                [gray, gray, gray, 255]
            }
        }
    }

    fn sample(&mut self, levels: &[Signal]) {
        if self.frame.sample(levels) {
            std::mem::swap(&mut self.scanning, &mut self.finished);
            self.scanning.clear();
            self.ready = true;
        }
        if self.strobe.sample(levels) && self.scanning.len() < PIXELS * 4 {
            let color = self.color(levels[self.pixel.slot]);
            self.scanning.extend_from_slice(&color);
        }
    }

    fn take_frame(&mut self) -> Vec<u8> {
        if !std::mem::take(&mut self.ready) {
            return Vec::new();
        }
        let captured = self.finished.len();
        let mut frame = std::mem::take(&mut self.finished);
        frame.resize(PIXELS * 4, 0);
        for pixel in frame[captured..].chunks_exact_mut(4) {
            pixel[3] = 255;
        }
        frame
    }
}

pub(crate) struct Observers {
    display: Option<Display>,
    audio: Option<Audio>,
    bus: Option<Bus>,
    trigger: Option<Trigger>,
}

impl Observers {
    pub(crate) fn configure(
        json: &str,
        circuit: &Circuit,
        levels: &[Signal],
    ) -> Result<Option<Box<Self>>, String> {
        let cfg: Config = serde_json::from_str(json).map_err(|e| e.to_string())?;
        if cfg.breakpoint.is_some() && cfg.bus.is_none() {
            return Err("A bus breakpoint requires a configured bus".into());
        }
        if cfg.display.is_none()
            && cfg.audio.is_none()
            && cfg.bus.is_none()
            && cfg.trigger.is_none()
        {
            return Ok(None);
        }
        let audio = cfg
            .audio
            .map(|a| Audio::new(a, circuit, levels))
            .transpose()?;
        let display = cfg
            .display
            .map(|d| Display::new(d, circuit, levels))
            .transpose()?;
        let bus = cfg
            .bus
            .map(|b| Bus::new(b, cfg.breakpoint, circuit, levels))
            .transpose()?;
        let trigger = cfg
            .trigger
            .map(|t| {
                let transition = Transition::new(&t.signal, t.edge, circuit, levels)?;
                let value = t
                    .value
                    .map(|s| Signal::parse(&s, transition.channel.width))
                    .transpose()?;
                Ok::<_, String>(Trigger { transition, value })
            })
            .transpose()?;
        Ok(Some(Box::new(Self {
            display,
            audio,
            bus,
            trigger,
        })))
    }

    pub(crate) fn sample(
        &mut self,
        levels: &[Signal],
        edge: u64,
        clock_toggled: bool,
        audio_timing: AudioTiming,
    ) -> Option<&'static str> {
        if let Some(d) = &mut self.display {
            d.sample(levels);
        }
        if let Some(audio) = &mut self.audio {
            audio.sample(levels, clock_toggled, audio_timing);
        }
        let bus = self
            .bus
            .as_mut()
            .is_some_and(|b| b.sample(levels, edge, clock_toggled));
        let trigger = self.trigger.as_mut().is_some_and(|t| {
            t.transition.sample(levels) && t.value.is_none_or(|v| v == t.transition.previous)
        });
        if bus {
            Some("breakpoint")
        } else if trigger {
            Some("trigger")
        } else {
            None
        }
    }

    /// Reconnect transition detection at a settled boundary without generating an event.
    pub(crate) fn baseline(&mut self, levels: &[Signal]) {
        let reset = |t: &mut Transition| t.previous = levels[t.channel.slot];
        if let Some(display) = &mut self.display {
            reset(&mut display.frame);
            reset(&mut display.strobe);
        }
        if let Some(audio) = &mut self.audio {
            reset(&mut audio.clock);
        }
        if let Some(strobe) = self.bus.as_mut().and_then(|bus| bus.strobe.as_mut()) {
            reset(strobe);
        }
        if let Some(trigger) = &mut self.trigger {
            reset(&mut trigger.transition);
        }
    }

    pub(crate) fn partial_raster(&self) -> Vec<u32> {
        self.display.as_ref().map_or_else(Vec::new, |display| {
            display
                .scanning
                .chunks_exact(4)
                .map(|rgba| u32::from_be_bytes([0, rgba[0], rgba[1], rgba[2]]))
                .collect()
        })
    }

    pub(crate) fn restore_partial_raster(&mut self, pixels: &[u32]) -> Result<(), String> {
        let Some(display) = &mut self.display else {
            return if pixels.is_empty() {
                Ok(())
            } else {
                Err("No display configured".into())
            };
        };
        if pixels.len() > PIXELS || pixels.iter().any(|&rgb| rgb > 0xffffff) {
            return Err("Invalid partial RGB raster".into());
        }
        display.scanning.clear();
        display.scanning.reserve(pixels.len() * 4);
        for rgb in pixels {
            let [_, r, g, b] = rgb.to_be_bytes();
            display.scanning.extend_from_slice(&[r, g, b, 255]);
        }
        Ok(())
    }

    pub(crate) fn audio_timeline(&self) -> Vec<f64> {
        self.audio.as_ref().map_or_else(Vec::new, |a| {
            vec![
                f64::from(a.held_level),
                a.pcm_phase as f64,
                (a.edge_rate / 2) as f64,
            ]
        })
    }

    pub(crate) fn restore_audio_timeline(&mut self, timeline: &[f64]) -> Result<(), String> {
        let Some(audio) = &mut self.audio else {
            return if timeline.is_empty() {
                Ok(())
            } else {
                Err("No audio configured".into())
            };
        };
        let &[held, phase, hz] = timeline else {
            return Err("Invalid audio timeline".into());
        };
        if !timeline
            .iter()
            .all(|n| n.is_finite() && n.fract() == 0. && *n >= 0.)
            || held > 255.
            || hz > f64::from(u32::MAX)
            || (hz != 0. && hz < f64::from(AUDIO_RATE / 2))
            || phase >= (2. * hz).max(1.)
        {
            return Err("Invalid audio timeline".into());
        }
        audio.held_level = held as u8;
        audio.pcm_phase = phase as u64;
        audio.edge_rate = 2 * hz as u64;
        Ok(())
    }

    pub(crate) fn take_trace(&mut self) -> String {
        self.bus
            .as_mut()
            .map_or_else(|| "[]".to_owned(), Bus::take_trace)
    }

    pub(crate) fn frame_ready(&self) -> bool {
        self.display.as_ref().is_some_and(|display| display.ready)
    }

    pub(crate) fn audio_ready(&self, timing: AudioTiming) -> bool {
        self.audio.as_ref().is_some_and(|audio| {
            let samples = if timing == AudioTiming::PlaybackClock {
                &audio.edge_samples
            } else {
                &audio.samples
            };
            samples.len() >= AUDIO_CHUNK
        })
    }

    pub(crate) fn set_audio_clock_hz(&mut self, hz: u32) {
        if let Some(audio) = &mut self.audio {
            audio.edge_rate = u64::from(hz) * 2;
            audio.pcm_phase = 0;
            audio.edge_samples.clear();
        }
    }

    pub(crate) fn take_audio(&mut self) -> Vec<u8> {
        self.audio
            .as_mut()
            .map_or_else(Vec::new, |a| a.samples.drain(..).collect())
    }

    pub(crate) fn take_edge_audio(&mut self) -> Vec<u8> {
        self.audio
            .as_mut()
            .map_or_else(Vec::new, |a| a.edge_samples.drain(..).collect())
    }

    pub(crate) fn take_frame(&mut self) -> Vec<u8> {
        self.display
            .as_mut()
            .map_or_else(Vec::new, Display::take_frame)
    }
}
