package com.pumplivetracker.android.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.pumplivetracker.android.data.model.ActiveRivalItem
import com.pumplivetracker.android.data.model.Formatters
import com.pumplivetracker.android.data.model.HotBreakoutItem
import com.pumplivetracker.android.data.repo.TrackerUiState
import com.pumplivetracker.android.ui.theme.LocalPumpPalette
import kotlinx.coroutines.delay

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PulseScreen(
    state: TrackerUiState,
    onOpenUrl: (String) -> Unit
) {
    val pal = LocalPumpPalette.current
    val context = LocalContext.current
    var selectedTab by remember { mutableIntStateOf(0) }
    var selectedBreakout by remember { mutableStateOf<HotBreakoutItem?>(null) }
    var selectedRival by remember { mutableStateOf<ActiveRivalItem?>(null) }
    var copiedMint by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(copiedMint) {
        if (copiedMint != null) {
            delay(1200)
            copiedMint = null
        }
    }

    val breakouts = state.summary?.hotBreakouts ?: emptyList()
    val rivals = state.summary?.activeRivals ?: emptyList()
    val dashboardUrl = state.summary?.resolvedDashboardUrl() ?: "https://pumplive.dorkstargames.com/"

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(pal.canvas)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        // Segmented Switcher
        Surface(
            color = pal.card,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, pal.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(modifier = Modifier.padding(4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                SegmentTab(
                    title = "Hot Breakouts (${breakouts.size})",
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    modifier = Modifier.weight(1f)
                )
                SegmentTab(
                    title = "Active Rivals (${rivals.size})",
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    modifier = Modifier.weight(1f)
                )
            }
        }

        LazyColumn(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (selectedTab == 0) {
                if (breakouts.isEmpty()) {
                    item { EmptyPulseCard("No breakouts passing threshold right now.") }
                } else {
                    itemsIndexed(breakouts.take(5), key = { _, it -> it.mint }) { idx, item ->
                        BreakoutRowCard(
                            item = item,
                            rank = idx + 1,
                            onClick = { selectedBreakout = item }
                        )
                    }
                }
            } else {
                if (rivals.isEmpty()) {
                    item { EmptyPulseCard("No active rivals streaming right now.") }
                } else {
                    itemsIndexed(rivals.take(5), key = { _, it -> it.mint }) { idx, item ->
                        RivalRowCard(
                            item = item,
                            rank = idx + 1,
                            onClick = { selectedRival = item }
                        )
                    }
                }
            }
        }

        Button(
            onClick = { onOpenUrl(dashboardUrl) },
            colors = ButtonDefaults.buttonColors(containerColor = pal.emerald, contentColor = Color.White),
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth().height(44.dp)
        ) {
            Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text("Open Full Web Terminal", fontWeight = FontWeight.Bold, fontSize = 13.5.sp)
        }
    }

    selectedBreakout?.let { item ->
        ModalBottomSheet(
            onDismissRequest = { selectedBreakout = null },
            containerColor = pal.card
        ) {
            CoinDetailSheetContent(
                ticker = Formatters.sanitizeTicker(item.ticker),
                name = item.name,
                mint = item.mint,
                subtitle = "${item.ageMin}m ago  ·  MC ${Formatters.shortUsd(item.mcapUsd)}  ·  Vol ${Formatters.shortUsd(item.volUsd)}  ·  ~${Formatters.shortUsd(item.estFeesUsd)} fees",
                isCopied = copiedMint == item.mint,
                onCopy = {
                    copyToClipboard(context, item.mint)
                    copiedMint = item.mint
                },
                onOpenPump = {
                    selectedBreakout = null
                    onOpenUrl("https://pump.fun/coin/${item.mint}")
                }
            )
        }
    }

    selectedRival?.let { item ->
        ModalBottomSheet(
            onDismissRequest = { selectedRival = null },
            containerColor = pal.card
        ) {
            CoinDetailSheetContent(
                ticker = Formatters.sanitizeTicker(item.ticker),
                name = item.name,
                mint = item.mint,
                subtitle = "${item.category}  ·  ${item.viewers} viewers  ·  Vol ${Formatters.shortUsd(item.volUsd)}  ·  ${item.ageMin}m",
                isCopied = copiedMint == item.mint,
                onCopy = {
                    copyToClipboard(context, item.mint)
                    copiedMint = item.mint
                },
                onOpenPump = {
                    selectedRival = null
                    onOpenUrl("https://pump.fun/coin/${item.mint}")
                }
            )
        }
    }
}

@Composable
private fun SegmentTab(title: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier) {
    val pal = LocalPumpPalette.current
    Surface(
        color = if (selected) pal.subtleCard else Color.Transparent,
        shape = RoundedCornerShape(7.dp),
        modifier = modifier.clickable { onClick() }
    ) {
        Box(modifier = Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
            Text(
                text = title,
                color = if (selected) pal.textPrimary else pal.textSecondary,
                fontSize = 12.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
            )
        }
    }
}

@Composable
private fun BreakoutRowCard(item: HotBreakoutItem, rank: Int, onClick: () -> Unit) {
    val pal = LocalPumpPalette.current
    Card(
        colors = CardDefaults.cardColors(containerColor = pal.card),
        border = BorderStroke(1.dp, pal.border),
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth().clickable { onClick() }
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (rank == 1) {
                Box(modifier = Modifier.width(3.dp).height(28.dp).clip(RoundedCornerShape(2.dp)).background(pal.emerald))
                Spacer(Modifier.width(8.dp))
            }

            Box(modifier = Modifier.width(20.dp), contentAlignment = Alignment.Center) {
                if (item.isLive) {
                    Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(pal.emerald))
                } else {
                    Text("$rank", color = pal.textSecondary, fontSize = 11.sp, fontWeight = FontWeight.Bold, style = TextStyle(fontFeatureSettings = "tnum"))
                }
            }

            Spacer(Modifier.width(8.dp))

            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(Formatters.sanitizeTicker(item.ticker), color = pal.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    if (item.graduated) {
                        Surface(color = pal.emerald.copy(alpha = 0.16f), shape = RoundedCornerShape(4.dp)) {
                            Text("GRAD", color = pal.emerald, fontSize = 9.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp))
                        }
                    }
                }
                Text(
                    text = "${item.ageMin}m  ·  MC ${Formatters.shortUsd(item.mcapUsd)}",
                    color = pal.textSecondary,
                    fontSize = 11.sp,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }

            Column(horizontalAlignment = Alignment.End) {
                Text(Formatters.shortUsd(item.volUsd), color = pal.emerald, fontSize = 13.5.sp, fontWeight = FontWeight.Bold, style = TextStyle(fontFeatureSettings = "tnum"))
                Text("~${Formatters.shortUsd(item.estFeesUsd)} fees", color = pal.violet, fontSize = 11.sp, style = TextStyle(fontFeatureSettings = "tnum"))
            }
        }
    }
}

@Composable
private fun RivalRowCard(item: ActiveRivalItem, rank: Int, onClick: () -> Unit) {
    val pal = LocalPumpPalette.current
    Card(
        colors = CardDefaults.cardColors(containerColor = pal.card),
        border = BorderStroke(1.dp, pal.border),
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth().clickable { onClick() }
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (rank == 1) {
                Box(modifier = Modifier.width(3.dp).height(28.dp).clip(RoundedCornerShape(2.dp)).background(pal.emerald))
                Spacer(Modifier.width(8.dp))
            }

            Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(pal.cyan))
            Spacer(Modifier.width(10.dp))

            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(Formatters.sanitizeTicker(item.ticker), color = pal.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Bold)
                    Surface(color = pal.cyan.copy(alpha = 0.14f), shape = RoundedCornerShape(99.dp)) {
                        Text(item.category, color = pal.cyan, fontSize = 9.5.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                    }
                }
                Text(
                    text = "${item.viewers} viewers  ·  ${item.ageMin}m",
                    color = pal.textSecondary,
                    fontSize = 11.sp,
                    style = TextStyle(fontFeatureSettings = "tnum")
                )
            }

            Text(Formatters.shortUsd(item.volUsd), color = pal.textPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Bold, style = TextStyle(fontFeatureSettings = "tnum"))
        }
    }
}

@Composable
private fun CoinDetailSheetContent(
    ticker: String,
    name: String,
    mint: String,
    subtitle: String,
    isCopied: Boolean,
    onCopy: () -> Unit,
    onOpenPump: () -> Unit
) {
    val pal = LocalPumpPalette.current
    Column(modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("$ticker${if (name.isNotBlank()) " — $name" else ""}", color = pal.textPrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold)
        Text(subtitle, color = pal.textSecondary, fontSize = 12.5.sp, style = TextStyle(fontFeatureSettings = "tnum"))
        Text(mint, color = pal.textSecondary, fontSize = 11.sp, style = TextStyle(fontFeatureSettings = "tnum"))

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(onClick = onCopy, modifier = Modifier.weight(1f)) {
                Icon(
                    imageVector = if (isCopied) Icons.Default.Check else Icons.Default.ContentCopy,
                    contentDescription = null,
                    tint = if (isCopied) pal.emerald else pal.textPrimary,
                    modifier = Modifier.size(16.dp)
                )
                Spacer(Modifier.width(6.dp))
                Text(if (isCopied) "Copied" else "Copy Mint", color = if (isCopied) pal.emerald else pal.textPrimary)
            }
            Button(
                onClick = onOpenPump,
                colors = ButtonDefaults.buttonColors(containerColor = pal.emerald, contentColor = Color.White),
                modifier = Modifier.weight(1f)
            ) {
                Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text("Pump.fun")
            }
        }
    }
}

@Composable
private fun EmptyPulseCard(msg: String) {
    val pal = LocalPumpPalette.current
    Card(colors = CardDefaults.cardColors(containerColor = pal.card), border = BorderStroke(1.dp, pal.border), modifier = Modifier.fillMaxWidth()) {
        Text(msg, color = pal.textSecondary, fontSize = 13.sp, modifier = Modifier.padding(20.dp))
    }
}

private fun copyToClipboard(context: Context, text: String) {
    val cm = context.getSystemService(ClipboardManager::class.java)
    cm.setPrimaryClip(ClipData.newPlainText("Mint Address", text))
}
