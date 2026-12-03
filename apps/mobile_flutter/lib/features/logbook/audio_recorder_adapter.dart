import 'dart:async';
import 'dart:io';

import 'package:audioplayers/audioplayers.dart' as audioplayers;
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart' as record;

/// Audio recording result payload.
class AudioRecordingResult {
  final List<int> bytes;
  final Duration duration;
  final String mimeType;
  final String filename;

  const AudioRecordingResult({
    required this.bytes,
    required this.duration,
    this.mimeType = 'audio/m4a',
    this.filename = 'logbook_audio.m4a',
  });
}

/// Abstract hardware port for audio recording and playback.
/// Eliminates mock crashes and avoids hardware mic requirements in tests.
abstract class AudioRecorderAdapter {
  bool get isRecording;
  bool get isPlaying;
  Stream<Duration> get durationStream;

  Future<bool> hasPermission();
  Future<void> startRecording();
  Future<AudioRecordingResult> stopRecording();
  Future<void> startPlayback(List<int> bytes);
  Future<void> stopPlayback();
  void dispose();
}

/// Deterministic fake recorder adapter for testing.
class FakeAudioRecorderAdapter implements AudioRecorderAdapter {
  bool _isRecording = false;
  bool _isPlaying = false;
  final StreamController<Duration> _durationController =
      StreamController<Duration>.broadcast();
  Timer? _timer;
  int _seconds = 0;
  List<int> nextResultBytes;
  Duration nextResultDuration;

  FakeAudioRecorderAdapter({
    List<int>? defaultBytes,
    Duration? defaultDuration,
  })  : nextResultBytes = defaultBytes ?? List<int>.filled(10240, 42),
        nextResultDuration = defaultDuration ?? const Duration(seconds: 15);

  @override
  bool get isRecording => _isRecording;

  @override
  bool get isPlaying => _isPlaying;

  @override
  Stream<Duration> get durationStream => _durationController.stream;

  @override
  Future<bool> hasPermission() async => true;

  @override
  Future<void> startRecording() async {
    _isRecording = true;
    _seconds = 0;
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      _seconds++;
      _durationController.add(Duration(seconds: _seconds));
    });
  }

  @override
  Future<AudioRecordingResult> stopRecording() async {
    _isRecording = false;
    _timer?.cancel();
    final duration = _seconds > 0 ? Duration(seconds: _seconds) : nextResultDuration;
    return AudioRecordingResult(
      bytes: nextResultBytes,
      duration: duration,
    );
  }

  @override
  Future<void> startPlayback(List<int> bytes) async {
    _isPlaying = true;
  }

  @override
  Future<void> stopPlayback() async {
    _isPlaying = false;
  }

  @override
  void dispose() {
    _timer?.cancel();
    _durationController.close();
  }
}

/// Production adapter recording real microphone audio via the `record`
/// package and previewing it through `audioplayers`. Recorded bytes are
/// AAC-encoded (m4a), which the backend STT pipeline accepts.
class DefaultAudioRecorderAdapter implements AudioRecorderAdapter {
  final record.AudioRecorder _recorder = record.AudioRecorder();
  final audioplayers.AudioPlayer _player = audioplayers.AudioPlayer();
  final StreamController<Duration> _durationController =
      StreamController<Duration>.broadcast();
  Timer? _timer;
  int _seconds = 0;
  bool _isRecording = false;
  String? _path;

  @override
  bool get isRecording => _isRecording;

  @override
  bool get isPlaying => _player.state == audioplayers.PlayerState.playing;

  @override
  Stream<Duration> get durationStream => _durationController.stream;

  @override
  Future<bool> hasPermission() => _recorder.hasPermission();

  @override
  Future<void> startRecording() async {
    if (await _recorder.hasPermission()) {
      // A writable absolute path is mandatory: a bare filename resolves to
      // the read-only filesystem root on Android and crashes the encoder
      // (EROFS). Use this app's cache directory.
      final dir = await getTemporaryDirectory();
      _path = '${dir.path}/logbook_audio.m4a';
      await _recorder.start(
        const record.RecordConfig(
          encoder: record.AudioEncoder.aacLc,
          bitRate: 64000,
          sampleRate: 16000,
          numChannels: 1,
        ),
        path: _path!,
      );
      _isRecording = true;
      _seconds = 0;
      _timer?.cancel();
      _timer = Timer.periodic(const Duration(seconds: 1), (t) {
        _seconds++;
        _durationController.add(Duration(seconds: _seconds));
      });
    } else {
      throw Exception('Izin mikrofon tidak diberikan');
    }
  }

  @override
  Future<AudioRecordingResult> stopRecording() async {
    _isRecording = false;
    _timer?.cancel();
    final stoppedPath = await _recorder.stop();
    _path = stoppedPath ?? _path;
    if (_path == null) {
      throw Exception('Perekaman gagal: tidak ada berkas yang dihasilkan');
    }
    final file = File(_path!);
    if (!await file.exists()) {
      throw Exception('Perekaman gagal: berkas audio tidak ditemukan');
    }
    final bytes = await file.readAsBytes();
    if (bytes.isEmpty) {
      throw Exception('Perekaman gagal: berkas audio kosong');
    }
    return AudioRecordingResult(
      bytes: bytes,
      duration: Duration(seconds: _seconds),
      mimeType: 'audio/mp4',
      filename: 'logbook_audio.m4a',
    );
  }

  @override
  Future<void> startPlayback(List<int> bytes) async {
    if (_path == null || !await File(_path!).exists()) {
      throw Exception('Tidak ada rekaman untuk diputar');
    }
    await _player.play(audioplayers.DeviceFileSource(_path!));
  }

  @override
  Future<void> stopPlayback() => _player.stop();

  @override
  void dispose() {
    _timer?.cancel();
    _durationController.close();
    _recorder.dispose();
    _player.dispose();
  }
}
