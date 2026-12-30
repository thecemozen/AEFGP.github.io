plugins { id("org.jetbrains.kotlin.jvm") }

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

dependencies { testImplementation("junit:junit:4.13.2") }

tasks.test { maxHeapSize = "2g" }

// Masaüstünde denemek için: ./gradlew :dsp:master -Pin=ses.wav -Pout=cikis.wav [-Ppreset=POP]
tasks.register<JavaExec>("master") {
    classpath = sourceSets["test"].runtimeClasspath
    mainClass.set("com.vokalstudyo.dsp.CliKt")
    args(listOf("in", "out", "preset").mapNotNull { project.findProperty(it)?.toString() })
}
