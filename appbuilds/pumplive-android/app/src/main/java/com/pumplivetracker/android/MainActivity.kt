package com.pumplivetracker.android

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Radar
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Widgets
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.pumplivetracker.android.data.repo.TrackerRepository
import com.pumplivetracker.android.service.LiveRadarService
import com.pumplivetracker.android.ui.screens.PulseScreen
import com.pumplivetracker.android.ui.screens.RadarScreen
import com.pumplivetracker.android.ui.screens.SettingsScreen
import com.pumplivetracker.android.ui.screens.WidgetsStudioScreen
import com.pumplivetracker.android.ui.theme.LocalPumpPalette
import com.pumplivetracker.android.ui.theme.PumpLiveTheme
import com.pumplivetracker.android.worker.WidgetSyncWorker
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val repo = TrackerRepository.get(this)

        setContent {
            val state by repo.uiState.collectAsState()
            PumpLiveTheme(themeMode = state.prefs.themeMode) {
                PumpLiveRoot(repo = repo)
            }
        }
    }
}

private enum class NavTab(val route: String, val label: String) {
    RADAR("radar", "Radar"),
    PULSE("pulse", "Pulse"),
    WIDGETS("widgets", "Widgets"),
    SETTINGS("settings", "Settings")
}

@Composable
private fun PumpLiveRoot(repo: TrackerRepository) {
    val pal = LocalPumpPalette.current
    val context = LocalContext.current
    val state by repo.uiState.collectAsState()
    val scope = rememberCoroutineScope()
    val navController = rememberNavController()
    val snackbarHostState = remember { SnackbarHostState() }

    var isRefreshing by remember { mutableStateOf(false) }
    var nowEpochMs by remember { mutableLongStateOf(System.currentTimeMillis()) }

    val notifPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            scope.launch {
                repo.prefsStore.setLiveRadarEnabled(true)
                LiveRadarService.start(context)
            }
        } else {
            scope.launch {
                snackbarHostState.showSnackbar("Notification permission is required for Live Radar.")
            }
        }
    }

    val toggleLiveRadar: (Boolean) -> Unit = { enable ->
        if (enable) {
            if (Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                scope.launch {
                    repo.prefsStore.setLiveRadarEnabled(true)
                    LiveRadarService.start(context)
                }
            }
        } else {
            scope.launch {
                repo.prefsStore.setLiveRadarEnabled(false)
                LiveRadarService.stop(context)
            }
        }
    }

    val openCustomTab: (String) -> Unit = { url ->
        runCatching {
            val intent = CustomTabsIntent.Builder().setShowTitle(true).build()
            intent.launchUrl(context, Uri.parse(url))
        }
    }

    // 1-second ticker for live countdown + initial immediate fetch
    LaunchedEffect(Unit) {
        scope.launch { repo.refresh(force = true) }
        while (true) {
            delay(1000)
            nowEpochMs = System.currentTimeMillis()
        }
    }

    Scaffold(
        containerColor = pal.canvas,
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            val currentRoute = navController.currentBackStackEntryAsState().value?.destination?.route
            NavigationBar(containerColor = pal.card) {
                NavTab.entries.forEach { tab ->
                    val icon = when (tab) {
                        NavTab.RADAR -> Icons.Default.Radar
                        NavTab.PULSE -> Icons.Default.Bolt
                        NavTab.WIDGETS -> Icons.Default.Widgets
                        NavTab.SETTINGS -> Icons.Default.Settings
                    }
                    NavigationBarItem(
                        selected = currentRoute == tab.route,
                        onClick = {
                            navController.navigate(tab.route) {
                                popUpTo(NavTab.RADAR.route) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        },
                        icon = { Icon(icon, contentDescription = tab.label) },
                        label = { Text(tab.label) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = pal.emerald,
                            selectedTextColor = pal.emerald,
                            unselectedIconColor = pal.textSecondary,
                            unselectedTextColor = pal.textSecondary,
                            indicatorColor = pal.emerald.copy(alpha = 0.14f)
                        )
                    )
                }
            }
        }
    ) { innerPadding ->
        Box(modifier = Modifier.padding(innerPadding)) {
            NavHost(navController = navController, startDestination = NavTab.RADAR.route) {
                composable(NavTab.RADAR.route) {
                    RadarScreen(
                        state = state,
                        nowEpochMs = nowEpochMs,
                        isRefreshing = isRefreshing,
                        onRefresh = {
                            scope.launch {
                                isRefreshing = true
                                repo.refresh(force = true)
                                isRefreshing = false
                            }
                        },
                        onToggleLiveRadar = { toggleLiveRadar(!state.prefs.liveRadarEnabled) },
                        onToggleDayMode = {
                            scope.launch {
                                val next = if (state.prefs.dayMode.raw == "all-days") {
                                    com.pumplivetracker.android.data.model.DayModeOption.DAY_AWARE
                                } else {
                                    com.pumplivetracker.android.data.model.DayModeOption.ALL_DAYS
                                }
                                repo.prefsStore.setDayMode(next)
                                repo.refresh(force = true)
                            }
                        }
                    )
                }

                composable(NavTab.PULSE.route) {
                    PulseScreen(state = state, onOpenUrl = openCustomTab)
                }

                composable(NavTab.WIDGETS.route) {
                    WidgetsStudioScreen(
                        state = state,
                        onToggleLiveRadar = toggleLiveRadar,
                        onSelectIconMode = { mode ->
                            scope.launch { repo.prefsStore.setStatusBarIconMode(mode) }
                        },
                        onSelectSubtitleMode = { mode ->
                            scope.launch { repo.prefsStore.setSubtitleMode(mode) }
                        },
                        onTogglePauseScreenOff = { v ->
                            scope.launch { repo.prefsStore.setPauseOnScreenOff(v) }
                        },
                        onToggleAutoStart = { v ->
                            scope.launch { repo.prefsStore.setAutoStartBeforeWindow(v) }
                        },
                        onShowMessage = { msg ->
                            scope.launch { snackbarHostState.showSnackbar(msg) }
                        }
                    )
                }

                composable(NavTab.SETTINGS.route) {
                    SettingsScreen(
                        state = state,
                        onThemeChange = { m -> scope.launch { repo.prefsStore.setThemeMode(m) } },
                        onTimezoneChange = { tz ->
                            scope.launch {
                                repo.prefsStore.setTimezonePreset(tz)
                                repo.refresh(force = true)
                            }
                        },
                        onUse24HourChange = { v -> scope.launch { repo.prefsStore.setUse24Hour(v) } },
                        onDayModeChange = { dm ->
                            scope.launch {
                                repo.prefsStore.setDayMode(dm)
                                repo.refresh(force = true)
                            }
                        },
                        onStrategyChange = { st ->
                            scope.launch {
                                repo.prefsStore.setStrategy(st)
                                repo.refresh(force = true)
                            }
                        },
                        onScoreAlertChange = { v -> scope.launch { repo.prefsStore.setScoreAlertEnabled(v) } },
                        onScoreThresholdChange = { t -> scope.launch { repo.prefsStore.setScoreAlertThreshold(t) } },
                        onPreWindowAlertChange = { v -> scope.launch { repo.prefsStore.setPreWindowAlertEnabled(v) } },
                        onAlertSoundChange = { v -> scope.launch { repo.prefsStore.setAlertSoundEnabled(v) } },
                        onLivePollSecChange = { s -> scope.launch { repo.prefsStore.setLiveRadarPollSec(s) } },
                        onWidgetRefreshMinChange = { m ->
                            scope.launch {
                                repo.prefsStore.setWidgetRefreshMin(m)
                                WidgetSyncWorker.schedule(context, m)
                            }
                        },
                        onOpenWebTerminal = openCustomTab
                    )
                }
            }
        }
    }
}
