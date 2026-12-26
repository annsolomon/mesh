package com.nexa.app.presentation.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material.icons.outlined.Warning
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.nexa.app.data.local.entity.SyncState
import com.nexa.app.presentation.theme.Nx

data class PostActions(
    val onOpen: (FeedItem) -> Unit = {},
    val onAuthor: (FeedItem) -> Unit = {},
    val onLike: (FeedItem) -> Unit = {},
    val onBookmark: (FeedItem) -> Unit = {},
    val onReply: (FeedItem) -> Unit = {},
    val onShare: (FeedItem) -> Unit = {},
    val onSignal: (FeedItem) -> Unit = {},
    val onCase: (String) -> Unit = {},
)

@Composable
fun PostCard(item: FeedItem, actions: PostActions, expanded: Boolean = false) {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = !expanded) { actions.onOpen(item) }
            .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp),
    ) {
        Column(Modifier.clickable(enabled = !item.unclaimed) { actions.onAuthor(item) }) {
            Avatar(item.authorName, item.authorId ?: item.handle, mesh = item.unclaimed)
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(item.authorName, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (item.verified) { Spacer(Modifier.width(4.dp)); VerifiedBadge() }
                Spacer(Modifier.width(4.dp))
                Text(
                    "@${item.handle} · ${relativeTime(item.createdAt)}",
                    style = MaterialTheme.typography.bodyMedium, color = Nx.Muted, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
            Provenance(item)
            if (item.accountKind != null) {
                Text(
                    buildString {
                        append(accountLabel(item.accountKind))
                        if (item.aiDrafted) append(" · written by its Industry AI")
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = if (item.aiDrafted) Nx.Warn else Nx.Muted,
                )
            }
            Spacer(Modifier.padding(top = 2.dp))
            Text(
                item.content,
                style = if (expanded) MaterialTheme.typography.bodyLarge.copy(fontSize = MaterialTheme.typography.titleMedium.fontSize) else MaterialTheme.typography.bodyLarge,
            )
            if (item.mediaUrl != null) {
                Spacer(Modifier.padding(top = 8.dp))
                AsyncImage(
                    model = item.mediaUrl,
                    contentDescription = "Attached image",
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxWidth().aspectRatio(16f / 10f).clip(RoundedCornerShape(16.dp)).border(0.6.dp, Nx.Line, RoundedCornerShape(16.dp)),
                )
            }
            if (item.place != null) {
                Text("📍 ${item.place}", style = MaterialTheme.typography.bodySmall, color = Nx.Muted, modifier = Modifier.padding(top = 4.dp))
            }
            IssueStrip(item, actions)
            if (item.origin == Origin.CLOUD) {
                Row(Modifier.fillMaxWidth().padding(top = 4.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Action(NxIcons.Reply, "Reply", if (item.replies > 0) item.replies.toString() else "", Nx.Muted) { actions.onReply(item) }
                    Action(
                        if (item.liked) Icons.Filled.Favorite else Icons.Outlined.FavoriteBorder, "Like",
                        if (item.likes > 0) item.likes.toString() else "", if (item.liked) Nx.Like else Nx.Muted,
                    ) { actions.onLike(item) }
                    Action(if (item.bookmarked) Icons.Filled.Star else Icons.Outlined.Star, "Bookmark", "", if (item.bookmarked) Nx.Violet else Nx.Muted) { actions.onBookmark(item) }
                    Action(NxIcons.ShareUp, "Share", "", Nx.Muted) { actions.onShare(item) }
                }
            } else {
                Spacer(Modifier.padding(top = 8.dp))
            }
        }
    }
    Line()
}

/** Where did this come from, and can we trust it? Always visible, never hidden in a menu. */
@Composable
private fun Provenance(item: FeedItem) {
    val tags = buildList {
        if (item.isDemo) add("DEMO")
        when (item.origin) {
            Origin.MESH_RECEIVED -> add("MESH")
            Origin.THIS_PHONE -> add("LOCAL")
            Origin.CLOUD -> if (item.viaMesh) add("MESH")
        }
        if (item.syncState == SyncState.PENDING) add("QUEUED")
        if (item.syncState == SyncState.REJECTED) add("NOT UPLOADED")
        when (item.signature) {
            "VALID", "SIGNED_INTACT" -> add("SIGNED")
            "INVALID" -> add("SIGNATURE FAILED")
            "UNKNOWN_KEY" -> add("SIGNED · UNPINNED KEY")
        }
    }
    if (tags.isEmpty()) return
    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 2.dp)) {
        tags.forEach { t ->
            when (t) {
                "DEMO" -> TruthTag("DEMO")
                "LOCAL" -> TruthTag("LOCAL")
                "MESH" -> Tag(if (item.hopCount > 0) "MESH · ${item.hopCount} HOP${if (item.hopCount == 1) "" else "S"}" else "MESH", Nx.Violet, Nx.VioletSoft)
                "QUEUED" -> Tag("QUEUED FOR UPLOAD", Nx.Warn, Nx.Warn.copy(alpha = 0.12f))
                "NOT UPLOADED" -> Tag("NOT UPLOADED", Nx.Danger, Nx.Danger.copy(alpha = 0.12f))
                "SIGNED" -> Tag("SIGNED", Nx.Ok, Nx.Ok.copy(alpha = 0.12f))
                "SIGNATURE FAILED" -> Tag("SIGNATURE FAILED", Nx.Danger, Nx.Danger.copy(alpha = 0.12f))
                else -> Tag(t)
            }
        }
    }
}

/** A post is never a signal until the author says so — Lens only suggests. */
@Composable
private fun IssueStrip(item: FeedItem, actions: PostActions) {
    if (item.caseId != null) {
        Row(
            Modifier.padding(top = 8.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Nx.VioletSoft)
                .clickable { actions.onCase(item.caseId) }.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Tracked as a public case", style = MaterialTheme.typography.labelMedium, color = Nx.Text, modifier = Modifier.weight(1f))
            Text("See progress →", style = MaterialTheme.typography.labelMedium, color = Nx.Violet)
        }
    } else if (item.signalSuggested) {
        Row(
            Modifier.padding(top = 8.dp).fillMaxWidth().clip(RoundedCornerShape(12.dp)).border(0.6.dp, Nx.Line, RoundedCornerShape(12.dp))
                .clickable { actions.onSignal(item) }.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Outlined.Warning, contentDescription = null, tint = Nx.Warn, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Column(Modifier.weight(1f)) {
                Text("Looks like a ${pretty(item.topic).lowercase()} issue", style = MaterialTheme.typography.labelMedium)
                Text("Report it so the right people see it", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
            }
            SeverityTag(item.severity)
        }
    }
}

@Composable
private fun Action(icon: ImageVector, label: String, count: String, tint: Color, onClick: () -> Unit) {
    Row(
        Modifier.clip(RoundedCornerShape(50)).clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(18.dp))
        if (count.isNotEmpty()) {
            Spacer(Modifier.width(4.dp))
            Text(count, style = MaterialTheme.typography.bodySmall, color = tint)
        }
    }
}

private fun accountLabel(kind: String): String = when (kind) {
    "COMPANY" -> "Company account"
    "NGO" -> "NGO account"
    "GOVERNMENT" -> "Government office"
    "REPRESENTATIVE" -> "Public representative"
    else -> "Verified account"
}
