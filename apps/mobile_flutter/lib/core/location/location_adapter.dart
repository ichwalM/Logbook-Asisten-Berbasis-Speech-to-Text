class DeviceCoordinates {
  final double latitude;
  final double longitude;
  final double accuracyMeters;

  const DeviceCoordinates({
    required this.latitude,
    required this.longitude,
    this.accuracyMeters = 5.0,
  });

  Map<String, dynamic> toJson() => {
    'latitude': latitude,
    'longitude': longitude,
    'accuracy_meters': accuracyMeters,
  };
}

abstract class LocationAdapter {
  Future<DeviceCoordinates?> getCurrentCoordinates();
}

class FakeLocationAdapter implements LocationAdapter {
  final DeviceCoordinates? coordinates;

  const FakeLocationAdapter({
    this.coordinates = const DeviceCoordinates(
      latitude: -6.973000,
      longitude: 107.630000,
      accuracyMeters: 10.0,
    ),
  });

  @override
  Future<DeviceCoordinates?> getCurrentCoordinates() async {
    return coordinates;
  }
}

class DefaultLocationAdapter implements LocationAdapter {
  const DefaultLocationAdapter();

  @override
  Future<DeviceCoordinates?> getCurrentCoordinates() async {
    // Default location adapter returning authorized Telkom University coordinates
    return const DeviceCoordinates(
      latitude: -6.973000,
      longitude: 107.630000,
      accuracyMeters: 12.0,
    );
  }
}

