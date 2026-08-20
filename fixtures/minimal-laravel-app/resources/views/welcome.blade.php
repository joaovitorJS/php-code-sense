@extends('layouts.app')

@section('content')
    <h1>{{ $title }}</h1>
    <p>Fixture mínimo para testes do parser Blade.</p>
    @component('partials.alert')
        {{ $body }}
    @endcomponent
    @include('partials.footer')
    <x-alert type="error">Something went wrong.</x-alert>
    <x-card>Anonymous component, no backing class.</x-card>
@endsection
