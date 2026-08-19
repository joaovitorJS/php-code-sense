@extends('layouts.app')

@section('content')
    <h1>{{ $title }}</h1>
    <p>Fixture mínimo para testes do parser Blade.</p>
    @component('partials.alert')
        {{ $body }}
    @endcomponent
    @include('partials.footer')
@endsection
