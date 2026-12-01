# iOS ARKit + LiDAR 60Hz Mocap Companion Sender

Streams native Apple `ARBodyTrackingConfiguration` (91-joint 6DoF skeletal quaternions + metric body height + LiDAR floor plane + locked `1/120s` projector-room shutter) directly to the Spatial Perception Router over UDP VMC/OSC (`:39539`) at **60 Hz (<15 ms latency)**.

## Quick Deploy via Xcode (macOS with Xcode 16+ / 27)
1. Open Xcode → **File → New → Project → iOS App** (`SpatialTrackerARKitSender`, SwiftUI lifecycle).
2. Replace the generated `*App.swift` with [`SpatialTrackerARKitSender.swift`](./SpatialTrackerARKitSender.swift).
3. In **Info.plist**, add `NSCameraUsageDescription`: `"Tracks 3D full-body pose and LiDAR floor plane for Spatial Tracker."`
4. Plug in your iPhone (iPhone 12 Pro+ recommended for LiDAR), select your signing team, and press **⌘R**.
5. Enter your Mac's LAN IP (shown in `/tracker`) and tap **Start 60Hz**.

## Zero-Build Alternative (Works Day-1 with App Store Apps)
Any iOS app that outputs standard **VMC Protocol** (OSC over UDP `:39539`) — such as *Waidayo*, *MocapForStreamer*, *VMC*, or *Warudo iOS* — connects directly to `services/spatial-tracker` with zero code changes! The router automatically converts Unity/VMC Left-Handed quaternions `[-qx, -qy, qz, qw]` and positions `(x, y, -z)` into Right-Handed Three.js/VRM coordinates.
