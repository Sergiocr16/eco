import SwiftUI

struct EcoLevelView: View {
    @Environment(EcoStore.self) private var store
    @Binding var path: [Route]
    @State private var askSignOut = false

    var body: some View {
        let projects = store.summary.projects
        let counts = StateCounts(store.summary.agents)
        Group {
            if projects.isEmpty {
                ScrollView {
                    VStack(spacing: 16) {
                        Text(store.lastError ?? L10n.empty).font(.eco(14)).foregroundStyle(Palette.text2).padding(.top, 8)
                        OptionsButton { askSignOut = true }
                    }
                }
            } else {
                TreeGraph(
                    root: TreeRoot(title: nil, icon: nil, counts: counts),
                    nodes: projects.sorted { ($0.rank, $0.title) < ($1.rank, $1.title) },
                    onOpen: open,
                    footer: footer,
                    onOptions: { askSignOut = true }
                )
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                HStack(spacing: 6) {
                    EcoLogo(size: 16)
                    Circle().fill(store.isStale || store.lastError != nil ? Palette.quiet : Palette.ok).frame(width: 6, height: 6)
                }
            }
        }
        .confirmationDialog(L10n.options, isPresented: $askSignOut) {
            Button(store.readAloud ? L10n.readAloudOn : L10n.readAloudOff) { store.readAloud.toggle() }
            Button(L10n.voice) { path.append(.voices) }
            Button(L10n.signOut, role: .destructive) { store.signOut() }
        }
    }

    private var footer: String? {
        if store.isStale { return L10n.stale }
        if store.lastError != nil { return store.lastError }
        return nil
    }

    private func open(_ node: Node) {
        if case .project(let name, _) = node { path.append(.project(name)) }
    }
}

struct ProjectLevelView: View {
    @Environment(EcoStore.self) private var store
    let project: String
    @Binding var path: [Route]

    var body: some View {
        let nodes = store.summary.children(ofProject: project)
        let name = project.isEmpty ? L10n.noProject : project
        TreeGraph(
            root: TreeRoot(title: name, icon: .glyph(.layers, GraphLook.projectColor(tone: nodes.flatMap(\.agents).first?.tone, name: project)),
                           counts: StateCounts(nodes.flatMap(\.agents))),
            nodes: nodes,
            onOpen: { open($0, path: $path) }
        )
    }
}

struct GroupLevelView: View {
    @Environment(EcoStore.self) private var store
    let groupId: String
    let project: String
    @Binding var path: [Route]

    var body: some View {
        let nodes = store.summary.children(ofGroup: groupId, project: project)
        let name = store.summary.groups.first { $0.id == groupId }?.name ?? groupId
        TreeGraph(
            root: TreeRoot(title: name, icon: .glyph(.group, Palette.group), counts: StateCounts(nodes.flatMap(\.agents))),
            nodes: nodes,
            onOpen: { open($0, path: $path) }
        )
    }
}

private func open(_ node: Node, path: Binding<[Route]>) {
    switch node {
    case .project(let name, _): path.wrappedValue.append(.project(name))
    case .group(let id, _, let project, _): path.wrappedValue.append(.group(id: id, project: project))
    case .agent(let a): path.wrappedValue.append(.agent(a.id))
    }
}
