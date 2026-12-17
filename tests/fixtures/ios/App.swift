import SwiftUI

@main
struct FixtureApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

struct ContentView: View {
    @State private var tapped = false

    var body: some View {
        VStack(spacing: 16) {
            Text("Hello KaaS")
            Button("Tap me") { tapped = true }
            if tapped { Text("Tapped") }
        }
    }
}
