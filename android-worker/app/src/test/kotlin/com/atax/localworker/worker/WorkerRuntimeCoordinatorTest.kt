package com.atax.localworker.worker

import com.atax.localworker.config.WorkerConfig
import com.atax.localworker.model.CancelAwareResponse
import com.atax.localworker.model.CompleteJobRequest
import com.atax.localworker.model.FleetResponse
import com.atax.localworker.model.HeartbeatRequest
import com.atax.localworker.model.LogReportRequest
import com.atax.localworker.model.PollRequest
import com.atax.localworker.model.PollResponse
import com.atax.localworker.model.RegisterResponse
import com.atax.localworker.model.StepReportRequest
import com.atax.localworker.model.WorkerDto
import com.atax.localworker.model.WorkerJobDto
import com.atax.localworker.model.WorkerJobStepDto
import com.atax.localworker.model.WorkerRegistrationRequest
import com.atax.localworker.model.WorkerRuntimeStatus
import com.atax.localworker.network.FleetRouter
import com.atax.localworker.network.WorkerApiClient
import kotlinx.serialization.json.buildJsonObject
import okhttp3.Request
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class WorkerRuntimeCoordinatorTest {

    @Test
    fun ssePushEvents_executeJobAndGracefulStopFinishesBeforeOffline() {
        val workspace = Files.createTempDirectory("atax-coord-test").toFile()
        val stoppedLatch = CountDownLatch(1)
        val firstStepStartedLatch = CountDownLatch(1)
        val secondQueuedOnDrainLatch = CountDownLatch(1)

        val queuedJobs = ArrayDeque<WorkerJobDto>()
        queuedJobs.add(
            WorkerJobDto(
                job_id = "ljob_1",
                repo_url = "https://github.com/dinilmusick/ATAX",
                repo_name = "ATAX",
                ref = "main",
                steps = listOf(WorkerJobStepDto(name = "sleep-work", cmd = "sleep 0.4 && echo done-1")),
            ),
        )
        val secondJob = WorkerJobDto(
            job_id = "ljob_2",
            repo_url = "https://github.com/dinilmusick/ATAX",
            repo_name = "ATAX",
            ref = "main",
            steps = listOf(WorkerJobStepDto(name = "should-skip", cmd = "echo never-claimed")),
        )

        val api = FakeWorkerApiClient(
            onPoll = {
                if (queuedJobs.isEmpty()) PollResponse(job = null) else PollResponse(job = queuedJobs.removeFirst())
            },
            onStep = { jobId, step ->
                if (jobId == "ljob_1" && step.step == "sleep-work" && step.status == "started") {
                    firstStepStartedLatch.countDown()
                }
            },
        )

        val fakeZip = ByteArrayOutputStream().apply {
            ZipOutputStream(this).use { zos ->
                zos.putNextEntry(ZipEntry("ATAX-main/"))
                zos.closeEntry()
                zos.putNextEntry(ZipEntry("ATAX-main/hello.txt"))
                zos.write("ok".toByteArray())
                zos.closeEntry()
            }
        }.toByteArray()

        val runner = JobRunner(gitBinaryProvider = { null }) { _, onStream ->
            onStream(ByteArrayInputStream(fakeZip))
        }
        val config = WorkerConfig(
            workerId = "pixel-test-android-arm64",
            serverUrls = listOf("https://worker-a.workers.dev"),
            token = "test-token",
            autoStartOnBoot = false,
        )

        val coordinator = WorkerRuntimeCoordinator(
            config = config,
            api = api,
            jobRunner = runner,
            workspaceRoot = workspace,
            deviceProfileProvider = {
                DeviceRuntimeProfile(
                    hostname = "Pixel Test",
                    arch = "arm64-v8a",
                    osRelease = "android-15",
                    cpus = 8,
                    capabilities = listOf("android", "sh", "github-archive"),
                    metadata = buildJsonObject {},
                    envExtras = emptyMap(),
                )
            },
            onStoppedCallback = { stoppedLatch.countDown() },
        )

        try {
            coordinator.start()
            assertTrue("SSE should open", api.sseOpenedLatch.await(5, TimeUnit.SECONDS))

            coordinator.handleSseEvent(
                "connected",
                """{"mode":"supabase_realtime","workerId":"pixel-test-android-arm64","fleetUrls":["https://worker-a.workers.dev","https://worker-b.workers.dev"],"hasQueuedJob":false}""",
            )
            assertEquals(
                listOf("https://worker-a.workers.dev", "https://worker-b.workers.dev"),
                coordinator.snapshot.value.fleetUrls,
            )

            // Push live fleet event from Supabase Realtime
            coordinator.handleSseEvent(
                "fleet_event",
                """{"appUrl":"https://worker-c.workers.dev","status":"active"}""",
            )
            assertTrue(coordinator.snapshot.value.fleetUrls.contains("https://worker-c.workers.dev"))

            // Push queued job event
            coordinator.handleSseEvent(
                "job_event",
                """{"jobId":"ljob_1","status":"queued","preferredWorkerId":"pixel-test-android-arm64"}""",
            )
            assertTrue("First step should start", firstStepStartedLatch.await(5, TimeUnit.SECONDS))

            // Request graceful stop while ljob_1 is executing, then push ljob_2
            queuedJobs.add(secondJob)
            coordinator.requestGracefulStop()
            coordinator.handleSseEvent(
                "job_event",
                """{"jobId":"ljob_2","status":"queued"}""",
            )
            secondQueuedOnDrainLatch.countDown()

            assertTrue("Coordinator should finish cleanly after ljob_1", stoppedLatch.await(8, TimeUnit.SECONDS))
            assertEquals(WorkerRuntimeStatus.STOPPED, coordinator.snapshot.value.status)

            // ljob_1 succeeded, ljob_2 was never claimed during drain, and worker marked offline
            assertEquals(listOf("ljob_1" to "succeeded"), api.completedJobs)
            assertEquals("offline", api.heartbeats.lastOrNull()?.status)
        } finally {
            coordinator.shutdownExecutors()
            workspace.deleteRecursively()
        }
    }

    private class FakeWorkerApiClient(
        private val onPoll: () -> PollResponse,
        private val onStep: (String, StepReportRequest) -> Unit,
    ) : WorkerApiClient {
        override val router = FleetRouter(listOf("https://worker-a.workers.dev"))
        val sseOpenedLatch = CountDownLatch(1)
        val completedJobs = CopyOnWriteArrayList<Pair<String, String>>()
        val heartbeats = CopyOnWriteArrayList<HeartbeatRequest>()

        override fun register(request: WorkerRegistrationRequest): RegisterResponse =
            RegisterResponse(ok = true, worker = WorkerDto(request.workerId), fleetUrls = router.snapshotUrls())

        override fun heartbeat(request: HeartbeatRequest) {
            heartbeats.add(request)
        }

        override fun pollNextJob(request: PollRequest): PollResponse = onPoll()

        override fun reportStep(jobId: String, request: StepReportRequest): CancelAwareResponse {
            onStep(jobId, request)
            return CancelAwareResponse(ok = true, cancelRequested = false)
        }

        override fun appendLog(jobId: String, request: LogReportRequest): CancelAwareResponse =
            CancelAwareResponse(ok = true, cancelRequested = false)

        override fun completeJob(jobId: String, request: CompleteJobRequest) {
            completedJobs.add(jobId to request.status)
        }

        override fun verifyFleet(): FleetResponse = FleetResponse(ok = true, fleetUrls = router.snapshotUrls())

        override fun openEventStream(workerId: String, baseUrl: String, listener: EventSourceListener): EventSource {
            val fakeSource = object : EventSource {
                override fun request(): Request = Request.Builder().url("$baseUrl/api/local-workers/events").build()
                override fun cancel() {
                    listener.onClosed(this)
                }
            }
            listener.onOpen(fakeSource, okhttp3.Response.Builder()
                .request(fakeSource.request())
                .protocol(okhttp3.Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .build())
            sseOpenedLatch.countDown()
            return fakeSource
        }

        override fun downloadBytes(url: String, onStream: (InputStream) -> Unit) = Unit
    }
}
