import SwiftUI

private enum ShareScreen: Hashable {
    case destinations
    case chats(ShareTask)
}

struct ShareView: View {
    @ObservedObject var model: ShareModel
    let close: () -> Void
    @State private var path: [ShareScreen] = []
    @FocusState private var noteFocused: Bool

    var body: some View {
        NavigationStack(path: $path) {
            content
                .navigationDestination(for: ShareScreen.self) { screen in
                    switch screen {
                    case .destinations: DestinationList(model: model, pick: pick)
                    case .chats(let task): ChatList(model: model, task: task, pick: pick)
                    }
                }
                .navigationTitle("Share to Traycer")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", action: close)
                            .disabled(!canCancel)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        if model.phase == .sending {
                            ProgressView().accessibilityLabel("Sending")
                        } else {
                            Button("Send") {
                                noteFocused = false
                                Task { await model.send() }
                            }
                            .disabled(!model.canSend)
                            .accessibilityIdentifier("share-send")
                        }
                    }
                }
        }
        .overlay {
            if model.covered {
                Color(.systemBackground).ignoresSafeArea().overlay { ProgressView() }
            }
        }
        .onChange(of: model.phase) { _, phase in
            if case .blocked = phase { path = [] }
            guard case .sent = phase else { return }
            UIAccessibility.post(notification: .announcement, argument: "Sent")
            Task {
                try? await Task.sleep(for: .seconds(0.9))
                close()
            }
        }
    }

    private var canCancel: Bool {
        switch model.phase {
        case .sending, .sent: false
        case .opening, .blocked, .editing: true
        }
    }

    private func pick(_ destination: PickedDestination) {
        model.picked = destination
        path = []
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .opening:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .blocked(let message):
            ContentUnavailableView {
                Label("Can't Share", systemImage: "exclamationmark.bubble")
            } description: {
                Text(message)
            }
        case .sent(let name):
            ContentUnavailableView {
                Label("Sent", systemImage: "checkmark.circle.fill")
            } description: {
                Text("To \(name)")
            }
        case .editing, .sending:
            form.disabled(model.phase == .sending)
        }
    }

    private var form: some View {
        Form {
            if model.unconfirmed != nil {
                Section {
                    Text("This may not have been sent. Trying again won't add it twice.")
                        .accessibilityIdentifier("share-unconfirmed")
                    Button("Try Again") { Task { await model.sendUnconfirmed() } }
                    Button("Discard", role: .destructive) { Task { await model.discardUnconfirmed() } }
                }
            } else if model.unreadable {
                Section {
                    Text("An earlier share can't be opened, and may not have been sent.")
                    Button("Discard", role: .destructive) { Task { await model.discardUnconfirmed() } }
                }
            }
            if let failure = model.failure {
                Section {
                    Label(failure.message, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                        .accessibilityIdentifier("share-failure")
                }
            }
            if let unconfirmed = model.unconfirmed {
                Section("To") {
                    DestinationLabel(
                        picked: PickedDestination(
                            destination: unconfirmed.destination, name: unconfirmed.destinationName,
                            detail: unconfirmed.destinationDetail))
                }
                if !unconfirmed.note.isEmpty {
                    Section("Note") { Text(unconfirmed.note) }
                }
                ContentSection(content: unconfirmed.content)
            } else if !model.unreadable {
                Section("To") {
                    NavigationLink(value: ShareScreen.destinations) {
                        if let picked = model.picked {
                            DestinationLabel(picked: picked)
                        } else {
                            Text("Choose a chat").foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("share-destination")
                }
                Section("Note") {
                    TextField("Add a note", text: $model.note, axis: .vertical)
                        .lineLimit(2...6)
                        .focused($noteFocused)
                        .accessibilityIdentifier("share-note")
                }
                ContentSection(content: model.content)
            }
        }
    }
}

private struct ContentSection: View {
    let content: SharedContent

    var body: some View {
        Section("Sharing") {
            ForEach(content.images) { image in
                if let picture = UIImage(data: image.data) {
                    Image(uiImage: picture)
                        .resizable()
                        .scaledToFit()
                        .frame(maxWidth: .infinity, maxHeight: 220)
                        .accessibilityLabel(image.fileName)
                }
            }
            if let text = content.text { Text(text).lineLimit(8) }
            if let url = content.separateURL {
                Label(url, systemImage: "link").lineLimit(3)
            }
        }
    }
}

private struct DestinationLabel: View {
    let picked: PickedDestination

    var body: some View {
        HStack(spacing: 12) {
            if picked.destination == .tracy { TracyAvatar() }
            VStack(alignment: .leading) {
                Text(picked.name)
                if let detail = picked.detail {
                    Text(detail).font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }
}

private struct TracyAvatar: View {
    private static let image = TracyConversation.avatar(side: 120)

    var body: some View {
        Image(uiImage: Self.image)
            .resizable()
            .frame(width: 32, height: 32)
            .clipShape(Circle())
            .accessibilityHidden(true)
    }
}

/// Tracy first when she is on, then the person's tasks, newest first.
private struct DestinationList: View {
    @ObservedObject var model: ShareModel
    let pick: (PickedDestination) -> Void
    @State private var query = ""
    @State private var tasks: [ShareTask] = []
    @State private var cursor: String?
    @State private var loading = true
    @State private var failure: String?
    @State private var attempt = 0

    private struct Search: Hashable {
        let query: String
        let attempt: Int
    }

    var body: some View {
        List {
            if model.tracyEnabled, query.isEmpty {
                Button {
                    pick(.tracy)
                } label: {
                    DestinationLabel(picked: .tracy)
                }
                .foregroundStyle(.primary)
                .accessibilityIdentifier("share-tracy")
            }
            Section("Tasks") {
                ForEach(tasks) { task in
                    NavigationLink(task.title, value: ShareScreen.chats(task))
                }
                if let failure {
                    Text(failure).foregroundStyle(.secondary)
                    Button("Try Again") { attempt += 1 }
                } else if loading {
                    ProgressView()
                } else if let cursor {
                    Button("Show More") { Task { await load(after: cursor) } }
                } else if tasks.isEmpty {
                    Text("No tasks found").foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("Send To")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search tasks")
        .task(id: Search(query: query, attempt: attempt)) {
            if !query.isEmpty {
                try? await Task.sleep(for: .milliseconds(300))
                if Task.isCancelled { return }
            }
            await load(after: nil)
        }
    }

    private func load(after start: String?) async {
        let asked = query
        loading = true
        failure = nil
        do {
            let (page, next) = try await model.tasks(matching: asked, after: start)
            guard asked == query else { return }
            tasks = start == nil ? page : tasks + page.filter { !tasks.contains($0) }
            cursor = next
        } catch {
            guard asked == query else { return }
            failure = ShareModel.failure(error).message
        }
        loading = false
    }
}

private struct ChatList: View {
    @ObservedObject var model: ShareModel
    let task: ShareTask
    let pick: (PickedDestination) -> Void
    @State private var chats: [ShareChat]?
    @State private var failure: String?
    @State private var attempt = 0

    var body: some View {
        List {
            if let failure {
                Text(failure).foregroundStyle(.secondary)
                Button("Try Again") { attempt += 1 }
            } else if let chats {
                ForEach(chats) { chat in
                    Button {
                        pick(PickedDestination(
                            destination: .chat(chat.destination), name: chat.title,
                            detail: [task.title, chat.team ? "Team" : nil].compactMap { $0 }.joined(separator: " · ")))
                    } label: {
                        VStack(alignment: .leading) {
                            Text(chat.title)
                            Text(detail(chat)).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .foregroundStyle(.primary)
                    .disabled(!chat.online)
                }
                if chats.isEmpty { Text("No chats you can send to").foregroundStyle(.secondary) }
            } else {
                ProgressView()
            }
        }
        .navigationTitle(task.title)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: attempt) {
            failure = nil
            do {
                chats = try await model.chats(in: task)
            } catch {
                failure = ShareModel.failure(error).message
            }
        }
    }

    private func detail(_ chat: ShareChat) -> String {
        [chat.team ? "Team" : nil, chat.computer, chat.online ? nil : "Offline"]
            .compactMap { $0 }.joined(separator: " · ")
    }
}
